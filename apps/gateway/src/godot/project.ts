/**
 * 项目目录落地全流程（三种模式）：
 * - template / empty：模板复制 → godot-ai 插件注入 → headless import →（minimal-2d 含）boot 冒烟 → 注册表入库；
 * - register：校验已有 Godot 项目目录（project.godot），缺 godot-ai 插件时经壳确认后注入（含 project.godot enabled 行改写 + import）。
 * fail-fast：import / 冒烟失败即抛错且不入库（磁盘上留下现场供排查，不做静默清理）。
 */

import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import type { GatewayDb } from '../db/client'
import { createProject, getProjectByPath, type ProjectRow } from '../db/repos'
import { ErrorCode, GatewayError } from '../errors'
import { assertInside, assertNotInsideAny } from '../fs/jail'
import { resolveGodotExe, runGodot } from './bin'

export type TemplateId = 'minimal-2d' | 'empty'

export interface ProjectCreatedResult {
  kind: 'created'
  project: ProjectRow
  importMs: number
  /** boot 冒烟耗时；null = 该模式跳过冒烟（empty） */
  smokeMs: number | null
  filesCopied: number
}

export interface ProjectRegisteredResult {
  kind: 'registered'
  project: ProjectRow
}

export type ProjectCreateOutcome = ProjectCreatedResult | ProjectRegisteredResult

const GODOT_AI_PLUGIN_LINE = 'res://addons/godot_ai/plugin.cfg'

/** 模板与 vendored 插件就位检查（启动缺料 fail-fast）。 */
export function assertTemplateReady(cfg: GatewayConfig, template: TemplateId): void {
  if (!existsSync(path.join(cfg.templatesDir, template, 'project.godot'))) {
    throw new GatewayError(ErrorCode.TemplateMissing, `模板缺失: ${path.join(cfg.templatesDir, template)}`)
  }
  if (!vendorPluginReady(cfg)) {
    throw new GatewayError(
      ErrorCode.VendorMissing,
      `vendored godot-ai 插件缺失或未配置: ${cfg.vendorPluginDir ?? '（vendorPluginDir 未配置）'}（按 vendor/VENDORING.md 复现）`
    )
  }
}

/** vendored 插件注入源就位（plugin.cfg 存在；cfg 未配置该字段视同缺失）。 */
function vendorPluginReady(cfg: GatewayConfig): boolean {
  return cfg.vendorPluginDir !== undefined && cfg.vendorPluginDir !== '' && existsSync(path.join(cfg.vendorPluginDir, 'plugin.cfg'))
}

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

/** 解析并监禁目标目录（R7）：相对路径锚定 projectsRoot；绝对路径禁入仓库受保护区。 */
export function resolveCreateTarget(cfg: GatewayConfig, targetPath: string | undefined, name: string): string {
  const target = targetPath !== undefined ? path.resolve(targetPath) : path.join(cfg.projectsRoot, slug(name))
  if (path.isAbsolute(targetPath ?? '')) {
    assertNotInsideAny(target, [cfg.repoRoot])
  } else {
    assertInside(cfg.projectsRoot, target)
  }
  return target
}

/** 注册/预检目录监禁（R7）：register 只接受显式绝对路径，禁入仓库受保护区。 */
function assertRegisterDirAllowed(cfg: GatewayConfig, dir: string): string {
  const resolved = path.resolve(dir)
  if (!path.isAbsolute(dir)) {
    throw new GatewayError(ErrorCode.BadRequest, `register 目录必须是绝对路径: ${dir}`)
  }
  assertNotInsideAny(resolved, [cfg.repoRoot])
  return resolved
}

function assertTargetDirUsable(target: string): void {
  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0) {
      throw new GatewayError(ErrorCode.ProjectExists, `目标目录已存在且非空: ${target}`)
    }
  } else {
    const parent = path.dirname(target)
    if (!existsSync(parent)) throw new GatewayError(ErrorCode.PathEscaped, `父目录不存在，拒绝隐式创建深路径: ${parent}`)
  }
}

async function runImport(godotExe: string, target: string): Promise<{ durationMs: number }> {
  const importResult = await runGodot(godotExe, ['--headless', '--path', target, '--import'], { timeoutMs: 180_000 })
  if (importResult.code !== 0) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `import 失败（exit ${importResult.code}）: ${target}`, {
      stderrTail: importResult.stderr.slice(-2000)
    })
  }
  return { durationMs: importResult.durationMs }
}

/**
 * 模板创建（template / empty 共用主体）：
 * - minimal-2d：可运行模板，import + boot 冒烟；
 * - empty：极简空项目，仅 import（无冒烟无测试骨架——smokeMs 返回 null）。
 */
export async function createProjectFromTemplate(
  db: GatewayDb,
  cfg: GatewayConfig,
  input: { name: string; description?: string | null; targetPath: string; template: TemplateId }
): Promise<ProjectCreatedResult> {
  assertTemplateReady(cfg, input.template)
  const templateDir = path.join(cfg.templatesDir, input.template)
  const target = resolveCreateTarget(cfg, input.targetPath, input.name)
  assertTargetDirUsable(target)

  copyDir(templateDir, target)
  copyDir(cfg.vendorPluginDir, path.join(target, 'addons', 'godot_ai'))

  const godotExe = resolveGodotExe(cfg)
  const importResult = await runImport(godotExe, target)

  let smokeMs: number | null = null
  if (input.template === 'minimal-2d') {
    const smoke = await runGodot(godotExe, ['--headless', '--path', target, '--quit-after', '120'], { timeoutMs: 60_000 })
    if (smoke.code !== 0) {
      throw new GatewayError(ErrorCode.ProjectInvalid, `boot 冒烟未通过（exit ${smoke.code}）: ${target}`, {
        stdoutTail: smoke.stdout.slice(-2000),
        stderrTail: smoke.stderr.slice(-2000)
      })
    }
    smokeMs = smoke.durationMs
  }

  const project = await createProject(db, { name: input.name, path: target, description: input.description })
  return {
    kind: 'created',
    project,
    importMs: importResult.durationMs,
    smokeMs,
    filesCopied: countFiles(templateDir) + countFiles(cfg.vendorPluginDir)
  }
}

/** 目录是否已注入 godot-ai 插件（文件面探测）。 */
export function hasGodotAiPlugin(dir: string): boolean {
  return existsSync(path.join(dir, 'addons', 'godot_ai', 'plugin.cfg'))
}

/**
 * 登记预检（只读，不改 fs）：jail 越界抛 E_PATH_ESCAPED，其余给结构化判定。
 * valid = 目录存在且含 project.godot；hasPlugin = 已注入 godot-ai。
 */
export function precheckRegisterDir(cfg: GatewayConfig, dir: string): { valid: boolean; hasProjectGodot: boolean; hasPlugin: boolean } {
  const resolved = assertRegisterDirAllowed(cfg, dir)
  const hasProjectGodot = existsSync(path.join(resolved, 'project.godot')) && statSync(resolved).isDirectory()
  return { valid: hasProjectGodot, hasProjectGodot, hasPlugin: hasGodotAiPlugin(resolved) }
}

/**
 * project.godot 启用 godot-ai 插件行：
 * - 已含插件行 → 原样返回（幂等）；
 * - 无 [editor_plugins] 段 → 追加段；
 * - 段内已有 enabled → 合并 PackedStringArray 条目。
 */
export function enableGodotAiInProjectGodot(dir: string): void {
  const file = path.join(dir, 'project.godot')
  const text = readFileSync(file, 'utf-8')
  if (text.includes(GODOT_AI_PLUGIN_LINE)) return

  const enabledLine = `enabled=PackedStringArray(${mergePackedStringArray(text, GODOT_AI_PLUGIN_LINE)})`
  const lines = text.split(/\r?\n/)
  const sectionIdx = lines.findIndex((l) => l.trim() === '[editor_plugins]')
  if (sectionIdx === -1) {
    const appended = `${text.replace(/\s*$/, '')}\n\n[editor_plugins]\n\n${enabledLine}\n`
    writeFileSync(file, appended, 'utf-8')
    return
  }
  const existingIdx = lines.findIndex((l) => /^\s*enabled\s*=/.test(l))
  if (existingIdx === -1) {
    lines.splice(sectionIdx + 1, 0, '', enabledLine)
  } else {
    lines[existingIdx] = enabledLine
  }
  writeFileSync(file, `${lines.join('\n').replace(/\s*$/, '')}\n`, 'utf-8')
}

function mergePackedStringArray(text: string, entry: string): string {
  const match = /enabled\s*=\s*PackedStringArray\(([^)]*)\)/.exec(text)
  if (match === null) return `"${entry}"`
  const existing = match[1]!
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
  return [...existing, `"${entry}"`].join(',')
}

/**
 * 登记已有 Godot 项目目录：
 * - 校验 project.godot（否则 E_PROJECT_INVALID）；
 * - injectPlugin=true 且缺插件 → 注入 addon 文件 + 改写 project.godot enabled 行 + headless import（壳 UI 已向用户确认）；
 * - 路径唯一约束与 createProject 相同（E_PROJECT_EXISTS）；
 * - name 缺省 = 目录名。
 */
export async function registerExistingProject(
  db: GatewayDb,
  cfg: GatewayConfig,
  input: { name?: string; description?: string | null; dir: string; injectPlugin: boolean }
): Promise<ProjectRegisteredResult> {
  if (input.injectPlugin && !vendorPluginReady(cfg)) {
    throw new GatewayError(
      ErrorCode.VendorMissing,
      `vendored godot-ai 插件缺失或未配置: ${cfg.vendorPluginDir ?? '（vendorPluginDir 未配置）'}（按 vendor/VENDORING.md 复现）`
    )
  }
  const dir = assertRegisterDirAllowed(cfg, input.dir)
  if (!existsSync(path.join(dir, 'project.godot')) || !statSync(dir).isDirectory()) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `登记目标缺 project.godot 或不是目录: ${dir}`)
  }

  if (!hasGodotAiPlugin(dir) && input.injectPlugin) {
    copyDir(cfg.vendorPluginDir, path.join(dir, 'addons', 'godot_ai'))
    enableGodotAiInProjectGodot(dir)
    await runImport(resolveGodotExe(cfg), dir)
  }

  const existing = getProjectByPath(db, dir)
  if (existing !== undefined) {
    throw new GatewayError(ErrorCode.ProjectExists, `项目路径已注册: ${dir}`)
  }
  const name = input.name !== undefined && input.name !== '' ? input.name : path.basename(dir)
  const project = await createProject(db, { name, path: dir, description: input.description })
  return { kind: 'registered', project }
}

/** 断言已注册项目的目录仍是合法 Godot 项目（test_run / editor_* 共用）。 */
export function assertProjectDir(project: ProjectRow): void {
  if (!existsSync(path.join(project.path, 'project.godot'))) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `项目目录缺 project.godot: ${project.path}`)
  }
  if (!statSync(project.path).isDirectory()) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `项目路径不是目录: ${project.path}`)
  }
}
