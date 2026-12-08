/**
 * 项目注册表（主进程单点，manager 页数据面）：
 * 项目即目录——元数据事实源 = <项目>/.anfogame/project.json；配套数据（gateway.db）同目录。
 * manager 阶段配套未启动：三模式创建/登记链路在此直接 spawn godot（import/冒烟），不经 gateway。
 *
 * 多项目并行前提：godot-ai 插件的端口唯一来源是用户级全局 EditorSettings（无 env/项目设置覆盖，
 * 见 vendored client_configurator.gd），故插件注入时打端口补丁（env 覆盖分支），submodule 保持原样；
 * gateway spawn 编辑器时注入分配端口（GODOT_AI_HTTP_PORT/WS_PORT），capability 文件名按端口区分。
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { McpAuthMode } from '../../shared/ipc'
import { runGodot, GODOT_RUN_TIMEOUT_IMPORT_MS, GODOT_RUN_TIMEOUT_SMOKE_MS } from '../godot-run'
import { resolveGodotPaths } from '../godot/launcher'

const PLUGIN_ENTRY_REL = path.join('addons', 'godot_ai', 'client_configurator.gd')
const PATCH_MARKER = 'GODOT_AI_HTTP_PORT'
const PROJECT_META_DIR = '.anfogame'
const PROJECT_META_FILE = 'project.json'

export type TemplateId = 'minimal-2d' | 'empty'

export interface ProjectMeta {
  id: string
  name: string
  description: string | null
  /** 项目目录绝对路径（恒不可改——项目身份锚点） */
  path: string
  createdAt: string
  /**
   * MCP 面鉴权模式（显式落盘值；undefined = 未显式设置 → 走 env/内置默认，见 main/mcp-auth.ts）。
   * 仅 /mcp 面受影响；其余 HTTP 面恒 fail-closed。
   */
  mcpAuth?: McpAuthMode
}

export interface ProjectCreatedResult {
  kind: 'created'
  project: ProjectMeta
  importMs: number
  /** boot 冒烟耗时；null = 该模式跳过冒烟（empty） */
  smokeMs: number | null
  filesCopied: number
}

export interface ProjectRegisteredResult {
  kind: 'registered'
  project: ProjectMeta
}

export type ProjectCreateOutcome = ProjectCreatedResult | ProjectRegisteredResult

export interface ProjectPrecheck {
  valid: boolean
  hasProjectGodot: boolean
  hasPlugin: boolean
  hasPortPatch: boolean
}

export interface RegistryContext {
  /** 仓库根（appRoot）——R7 监禁禁区 */
  appRoot: string
  godotExe: string
  vendorPluginDir: string
  templatesDir: string
}

export function createRegistryContext(appRoot: string): RegistryContext {
  // dev 模式 appRoot = apps/shell（package.json 所在）；vendor/templates 锚定仓库根（上跳两级，
  // 与 gateway sidecar 入口/godot exe 的推导一致）。打包形态落地时需同步调整。
  const repoRoot = path.resolve(appRoot, '..', '..')
  return {
    appRoot,
    godotExe: resolveGodotPaths(appRoot).exe,
    vendorPluginDir: path.join(repoRoot, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai'),
    templatesDir: path.join(repoRoot, 'templates')
  }
}

/* ----------------------------- project.json（元数据事实源） ----------------------------- */

function metaFileOf(dir: string): string {
  return path.join(dir, PROJECT_META_DIR, PROJECT_META_FILE)
}

export function readProjectMeta(dir: string): ProjectMeta | null {
  const file = metaFileOf(dir)
  if (!existsSync(file)) return null
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'))
  } catch {
    throw new ServiceError('E_PROJECT_INVALID', `project.json 不是合法 JSON: ${file}`)
  }
  const rec = raw as Record<string, unknown>
  if (typeof rec['id'] !== 'string' || typeof rec['name'] !== 'string' || typeof rec['path'] !== 'string') {
    throw new ServiceError('E_PROJECT_INVALID', `project.json 缺 id/name/path: ${file}`)
  }
  const description = rec['description']
  const mcpAuth = rec['mcpAuth']
  if (mcpAuth !== undefined && mcpAuth !== 'required' && mcpAuth !== 'optional') {
    throw new ServiceError('E_PROJECT_INVALID', `project.json 的 mcpAuth 非法: ${String(mcpAuth)}（须为 required|optional）: ${file}`)
  }
  return {
    id: rec['id'],
    name: rec['name'],
    description: typeof description === 'string' ? description : null,
    path: rec['path'],
    createdAt: typeof rec['createdAt'] === 'string' ? rec['createdAt'] : '',
    ...(mcpAuth === undefined ? {} : { mcpAuth })
  }
}

function writeProjectMeta(meta: ProjectMeta): void {
  mkdirSync(path.join(meta.path, PROJECT_META_DIR), { recursive: true })
  writeFileSync(metaFileOf(meta.path), JSON.stringify(meta, null, 2) + '\n', 'utf-8')
}

/** 更新元数据（name/description/mcpAuth；description null = 清空；path 恒不可改）。 */
export function updateProjectMeta(
  dir: string,
  patch: { name?: string; description?: string | null; mcpAuth?: McpAuthMode }
): ProjectMeta {
  const meta = readProjectMeta(dir)
  if (meta === null) throw new ServiceError('E_PROJECT_INVALID', `项目未登记（缺 .anfogame/project.json）: ${dir}`)
  if (patch.name !== undefined) meta.name = patch.name
  if (patch.description !== undefined) meta.description = patch.description
  if (patch.mcpAuth !== undefined) meta.mcpAuth = patch.mcpAuth
  writeProjectMeta(meta)
  logger.info('project meta updated', { path: dir })
  return meta
}

/* ----------------------------- 目录与监禁 ----------------------------- */

function slug(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : `project-${Date.now()}`
}

function countFiles(dir: string): number {
  let n = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name))
    else n += 1
  }
  return n
}

function copyDir(src: string, dest: string): void {
  cpSync(src, dest, { recursive: true, force: true, errorOnExist: false })
}

/** R7 监禁：目标目录禁入仓库受保护区（manager 页恒传显式绝对路径）。 */
function assertDirAllowed(ctx: RegistryContext, dir: string): string {
  const resolved = path.resolve(dir)
  if (!path.isAbsolute(dir)) {
    throw new ServiceError('E_BAD_REQUEST', `目录必须是绝对路径: ${dir}`)
  }
  const forbidden = path.resolve(ctx.appRoot)
  if (resolved === forbidden || resolved.startsWith(forbidden + path.sep)) {
    throw new ServiceError('E_PATH_ESCAPED', `路径越狱：${resolved} 落在仓库受保护区内（R7）`)
  }
  return resolved
}

function assertTargetDirUsable(target: string): void {
  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0) {
      throw new ServiceError('E_PROJECT_EXISTS', `目标目录已存在且非空: ${target}`)
    }
  } else {
    const parent = path.dirname(target)
    if (!existsSync(parent)) throw new ServiceError('E_PATH_ESCAPED', `父目录不存在，拒绝隐式创建深路径: ${parent}`)
  }
}

/* ----------------------------- godot-ai 插件：注入 + 端口补丁 ----------------------------- */

function hasGodotAiPlugin(dir: string): boolean {
  return existsSync(path.join(dir, 'addons', 'godot_ai', 'plugin.cfg'))
}

function pluginEntryFile(dir: string): string {
  return path.join(dir, PLUGIN_ENTRY_REL)
}

function hasPortPatch(dir: string): boolean {
  const file = pluginEntryFile(dir)
  return existsSync(file) && readFileSync(file, 'utf-8').includes(PATCH_MARKER)
}

const ENV_PATCH_HTTP =
  '\tvar env_port := OS.get_environment("GODOT_AI_HTTP_PORT")\n' +
  '\tif env_port != "":\n' +
  '\t\tvar parsed_env_port := int(env_port)\n' +
  '\t\tif parsed_env_port >= 1024 and parsed_env_port <= 65535:\n' +
  '\t\t\treturn parsed_env_port\n'
const ENV_PATCH_WS =
  '\tvar env_port := OS.get_environment("GODOT_AI_WS_PORT")\n' +
  '\tif env_port != "":\n' +
  '\t\tvar parsed_env_port := int(env_port)\n' +
  '\t\tif parsed_env_port >= 1024 and parsed_env_port <= 65535:\n' +
  '\t\t\treturn parsed_env_port\n'
// 锚点用正则（容忍 CRLF 与缩进精确单 tab），上游升级致签名漂移时 fail-fast
const RE_ANCHOR_HTTP = /(static func http_port\(\) -> int:\r?\n)(\tvar override := v4_endpoint_ports_status\(\))/
const RE_ANCHOR_WS = /(static func ws_port\(\) -> int:\r?\n)(\tvar override := v4_endpoint_ports_status\(\))/

/**
 * 端口补丁（幂等）：client_configurator.gd 的 http_port()/ws_port() 读取链头部插入 env 分支
 * （GODOT_AI_HTTP_PORT/WS_PORT 合法值优先，回落 EditorSettings）。submodule 保持原样；
 * 上游升级致签名漂移时 fail-fast（E_PLUGIN_PATCH_FAILED），不静默产出无补丁副本。
 */
export function applyPortEnvPatch(pluginDir: string): void {
  const file = pluginEntryFile(pluginDir)
  if (!existsSync(file)) {
    throw new ServiceError('E_PLUGIN_PATCH_FAILED', `插件端口补丁目标不存在: ${file}`)
  }
  const text = readFileSync(file, 'utf-8')
  if (text.includes(PATCH_MARKER)) return // 幂等
  if (!RE_ANCHOR_HTTP.test(text) || !RE_ANCHOR_WS.test(text)) {
    throw new ServiceError('E_PLUGIN_PATCH_FAILED', `插件端口读取锚点漂移（上游升级？）: ${file}`)
  }
  const patched = text.replace(RE_ANCHOR_HTTP, `$1${ENV_PATCH_HTTP}$2`).replace(RE_ANCHOR_WS, `$1${ENV_PATCH_WS}$2`)
  writeFileSync(file, patched, 'utf-8')
  logger.info('godot-ai plugin port patch applied', { file })
}

/* ----------------------------- 创建 / 登记 ----------------------------- */

function assertTemplateReady(ctx: RegistryContext, template: TemplateId): void {
  if (!existsSync(path.join(ctx.templatesDir, template, 'project.godot'))) {
    throw new ServiceError('E_TEMPLATE_MISSING', `模板缺失: ${path.join(ctx.templatesDir, template)}`)
  }
  if (!existsSync(path.join(ctx.vendorPluginDir, 'plugin.cfg'))) {
    throw new ServiceError('E_VENDOR_MISSING', `vendored godot-ai 插件缺失: ${ctx.vendorPluginDir}（按 vendor/VENDORING.md 复现）`)
  }
}

async function runImport(ctx: RegistryContext, target: string): Promise<{ durationMs: number }> {
  const importResult = await runGodot(ctx.godotExe, ['--headless', '--path', target, '--import'], {
    timeoutMs: GODOT_RUN_TIMEOUT_IMPORT_MS
  })
  if (importResult.code !== 0) {
    throw new ServiceError('E_PROJECT_INVALID', `import 失败（exit ${String(importResult.code)}）: ${target}`)
  }
  return { durationMs: importResult.durationMs }
}

/**
 * 模板创建（template / empty 共用主体）：
 * - minimal-2d：可运行模板，import + boot 冒烟；
 * - empty：极简空项目，仅 import（无冒烟无测试骨架——smokeMs 返回 null）。
 * 成功后写 .anfogame/project.json（登记）。
 */
export async function createProjectFromTemplate(
  ctx: RegistryContext,
  input: { name: string; description?: string | null; targetPath: string; template: TemplateId; mcpAuth?: McpAuthMode }
): Promise<ProjectCreatedResult> {
  assertTemplateReady(ctx, input.template)
  const templateDir = path.join(ctx.templatesDir, input.template)
  const target = assertDirAllowed(ctx, path.resolve(input.targetPath))
  assertTargetDirUsable(target)

  copyDir(templateDir, target)
  copyDir(ctx.vendorPluginDir, path.join(target, 'addons', 'godot_ai'))
  applyPortEnvPatch(target)

  const importResult = await runImport(ctx, target)

  let smokeMs: number | null = null
  if (input.template === 'minimal-2d') {
    const smoke = await runGodot(ctx.godotExe, ['--headless', '--path', target, '--quit-after', '120'], {
      timeoutMs: GODOT_RUN_TIMEOUT_SMOKE_MS
    })
    if (smoke.code !== 0) {
      throw new ServiceError('E_PROJECT_INVALID', `boot 冒烟未通过（exit ${String(smoke.code)}）: ${target}`)
    }
    smokeMs = smoke.durationMs
  }

  const meta: ProjectMeta = {
    id: randomUUID(),
    name: input.name,
    description: input.description ?? null,
    path: target,
    createdAt: new Date().toISOString(),
    ...(input.mcpAuth === undefined ? {} : { mcpAuth: input.mcpAuth })
  }
  writeProjectMeta(meta)
  logger.info('project created from template', { template: input.template, path: target })
  return {
    kind: 'created',
    project: meta,
    importMs: importResult.durationMs,
    smokeMs,
    filesCopied: countFiles(templateDir) + countFiles(ctx.vendorPluginDir)
  }
}

/**
 * 登记预检（只读，不改 fs）：jail 越界抛 E_PATH_ESCAPED，其余给结构化判定。
 * valid = 目录存在且含 project.godot。
 */
export function precheckRegisterDir(ctx: RegistryContext, dir: string): ProjectPrecheck {
  const resolved = assertDirAllowed(ctx, dir)
  const hasProjectGodot = existsSync(path.join(resolved, 'project.godot')) && statSync(resolved).isDirectory()
  return {
    valid: hasProjectGodot,
    hasProjectGodot,
    hasPlugin: hasGodotAiPlugin(resolved),
    hasPortPatch: hasPortPatch(resolved)
  }
}

/**
 * 登记已有 Godot 项目目录：
 * - 校验 project.godot（否则 E_PROJECT_INVALID）；
 * - injectPlugin=true → 安装配套（复制缺件 + 端口补丁 + import）；false 且已含插件但缺补丁 → 同样补写
 *   （多项目并行的端口隔离前提；确认语义由 manager 页对话框承担）；无插件且不注入 → 零侵入登记；
 * - name 缺省 = 目录名；成功后写 .anfogame/project.json。
 */
export async function registerExistingProject(
  ctx: RegistryContext,
  input: { name?: string; description?: string | null; dir: string; injectPlugin: boolean; mcpAuth?: McpAuthMode }
): Promise<ProjectRegisteredResult> {
  const dir = assertDirAllowed(ctx, input.dir)
  if (!existsSync(path.join(dir, 'project.godot')) || !statSync(dir).isDirectory()) {
    throw new ServiceError('E_PROJECT_INVALID', `登记目标缺 project.godot 或不是目录: ${dir}`)
  }
  const existing = readProjectMeta(dir)
  if (existing !== null) throw new ServiceError('E_PROJECT_EXISTS', `项目已登记: ${dir}`)

  const hadPlugin = hasGodotAiPlugin(dir)
  // 安装配套语义（injectPlugin）：复制缺失件 + 端口补丁 + import；
  // 已含插件但缺端口补丁 → 仅补丁（纯文本改写，无 import）；injectPlugin=false 且无插件 → 零侵入登记
  let copied = false
  if (input.injectPlugin || hadPlugin) {
    if (!existsSync(path.join(ctx.vendorPluginDir, 'plugin.cfg'))) {
      throw new ServiceError('E_VENDOR_MISSING', `vendored godot-ai 插件缺失: ${ctx.vendorPluginDir}（按 vendor/VENDORING.md 复现）`)
    }
    if (!hadPlugin) {
      copyDir(ctx.vendorPluginDir, path.join(dir, 'addons', 'godot_ai'))
      copied = true
    }
    applyPortEnvPatch(dir)
    if (copied) await runImport(ctx, dir)
  }

  const name = input.name !== undefined && input.name !== '' ? input.name : path.basename(dir)
  const meta: ProjectMeta = {
    id: randomUUID(),
    name,
    description: input.description ?? null,
    path: dir,
    createdAt: new Date().toISOString(),
    ...(input.mcpAuth === undefined ? {} : { mcpAuth: input.mcpAuth })
  }
  writeProjectMeta(meta)
  logger.info('project registered', { path: dir, injectPlugin: input.injectPlugin, copied })
  return { kind: 'registered', project: meta }
}
