/**
 * project_create 全流程：模板复制 → godot-ai 插件注入 → headless import → boot 冒烟 → 注册表入库。
 * fail-fast：import / 冒烟失败即抛错且不入库（磁盘上留下现场供排查，不做静默清理）。
 */

import { cpSync, existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import type { GatewayDb } from '../db/client'
import { createProject, type ProjectRow } from '../db/repos'
import { ErrorCode, GatewayError } from '../errors'
import { assertInside, assertNotInsideAny } from '../fs/jail'
import { resolveGodotExe, runGodot } from './bin'

export interface ProjectCreateResult {
  project: ProjectRow
  importMs: number
  smokeMs: number
  filesCopied: number
}

/** 模板与 vendored 插件就位检查（启动缺料 fail-fast）。 */
export function assertTemplateReady(cfg: GatewayConfig): void {
  if (!existsSync(path.join(cfg.templatesDir, 'minimal-2d', 'project.godot'))) {
    throw new GatewayError(ErrorCode.TemplateMissing, `模板缺失: ${path.join(cfg.templatesDir, 'minimal-2d')}`)
  }
  if (!existsSync(path.join(cfg.vendorPluginDir, 'plugin.cfg'))) {
    throw new GatewayError(
      ErrorCode.VendorMissing,
      `vendored godot-ai 插件缺失: ${cfg.vendorPluginDir}（按 vendor/VENDORING.md 复现）`
    )
  }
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

export async function createProjectFromTemplate(
  db: GatewayDb,
  cfg: GatewayConfig,
  input: { name: string; targetPath?: string }
): Promise<ProjectCreateResult> {
  assertTemplateReady(cfg)
  const templateDir = path.join(cfg.templatesDir, 'minimal-2d')
  const target = resolveCreateTarget(cfg, input.targetPath, input.name)

  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0) {
      throw new GatewayError(ErrorCode.ProjectExists, `目标目录已存在且非空: ${target}`)
    }
  } else {
    const parent = path.dirname(target)
    if (!existsSync(parent)) throw new GatewayError(ErrorCode.PathEscaped, `父目录不存在，拒绝隐式创建深路径: ${parent}`)
  }

  copyDir(templateDir, target)
  copyDir(cfg.vendorPluginDir, path.join(target, 'addons', 'godot_ai'))

  const godotExe = resolveGodotExe(cfg)

  const importResult = await runGodot(godotExe, ['--headless', '--path', target, '--import'], { timeoutMs: 180_000 })
  if (importResult.code !== 0) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `模板 import 失败（exit ${importResult.code}）: ${target}`, {
      stderrTail: importResult.stderr.slice(-2000)
    })
  }

  const smoke = await runGodot(godotExe, ['--headless', '--path', target, '--quit-after', '120'], { timeoutMs: 60_000 })
  if (smoke.code !== 0) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `boot 冒烟未通过（exit ${smoke.code}）: ${target}`, {
      stdoutTail: smoke.stdout.slice(-2000),
      stderrTail: smoke.stderr.slice(-2000)
    })
  }

  const project = await createProject(db, { name: input.name, path: target })
  return {
    project,
    importMs: importResult.durationMs,
    smokeMs: smoke.durationMs,
    filesCopied: countFiles(templateDir) + countFiles(cfg.vendorPluginDir)
  }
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
