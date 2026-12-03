/**
 * sand3d 工具：3D 资产生成（程序源码落盘 SSOT → runner 有界执行 → GLB/预览落项目）
 * 与 vendored 官方文档按需读。路由薄：schema 校验（registry 层）→ jail 监禁（单点）→ 执行 → 返回。
 * 落盘布局：程序与产物同目录同基名 <dir>/<name>.py|.glb；预览 PNG 归 gateway 元数据区
 * .anfogame/sand3d/（以 .gdignore 挡 Godot 导入）。项目内 .anfogame 为保留目录，agent 参数不可入。
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ErrorCode, GatewayError } from '../errors'
import { assertInside, assertNotInsideAny } from '../fs/jail'
import { runSand3dRunner } from '../sand3d/runner'
import type { ToolRegistry } from './registry'
import {
  TOOL_DESCRIPTIONS,
  sand3dDocsArgs,
  sand3dRunArgs,
  type Sand3dDocsArgs,
  type Sand3dRunArgs
} from './schemas'
import { readVendoredDoc } from './vendored-doc'

const RESERVED_PROJECT_DIR = '.anfogame'
const DEFAULT_DIR = 'assets/3d'

/** 项目内相对路径 → 监禁后的绝对路径（jail 单点复核：拒绝对路径/`..`/符号链接出根/保留目录）。 */
function jailProjectRel(projectRoot: string, rel: string): string {
  const abs = assertInside(projectRoot, path.resolve(projectRoot, rel))
  assertNotInsideAny(abs, [path.join(projectRoot, RESERVED_PROJECT_DIR)])
  return abs
}

function toRelForward(projectRoot: string, abs: string): string {
  return path.relative(projectRoot, abs).split(path.sep).join('/')
}

/** 确保预览元数据区存在且带 .gdignore（挡 Godot 导入；幂等）。 */
function ensurePreviewArea(projectRoot: string): string {
  const metaDir = path.join(projectRoot, RESERVED_PROJECT_DIR)
  const gdignore = path.join(metaDir, '.gdignore')
  if (!existsSync(gdignore)) {
    mkdirSync(metaDir, { recursive: true })
    writeFileSync(gdignore, '', 'utf-8')
  }
  const previewDir = path.join(metaDir, 'sand3d')
  if (!existsSync(previewDir)) mkdirSync(previewDir, { recursive: true })
  return previewDir
}

/** 工具依赖（显式注入；缺省走真实 runner。测试注入 fake，覆盖 jail/信封/审计行为）。 */
export interface Sand3dToolDeps {
  runRunner?: typeof runSand3dRunner
}

export function registerSand3dTools(registry: ToolRegistry, deps: Sand3dToolDeps = {}): void {
  const runRunner = deps.runRunner ?? runSand3dRunner
  registry.register({
    name: 'sand3d_run',
    description: TOOL_DESCRIPTIONS.sand3d_run,
    inputSchema: sand3dRunArgs,
    async run(ctx, args: Sand3dRunArgs) {
      const projectRoot = ctx.activeProject.path
      const dirAbs = jailProjectRel(projectRoot, args.dir ?? DEFAULT_DIR)

      let programAbs: string
      if (args.program !== undefined) {
        programAbs = path.join(dirAbs, `${args.name}.py`)
        mkdirSync(dirAbs, { recursive: true })
        writeFileSync(programAbs, args.program, 'utf-8')
      } else {
        // programPath 分支：programPath 在 schema 层保证存在
        const rel = args.programPath as string
        programAbs = jailProjectRel(projectRoot, rel)
        if (!rel.endsWith('.py')) {
          throw new GatewayError(ErrorCode.BadRequest, `programPath 必须指向 .py 文件: ${rel}`)
        }
        if (!existsSync(programAbs)) {
          throw new GatewayError(ErrorCode.BadRequest, `程序文件不存在: ${toRelForward(projectRoot, programAbs)}（先以 program 传入源码落盘，或修正路径）`)
        }
      }

      const render = args.render ?? true
      const previewAbs = path.join(ensurePreviewArea(projectRoot), `${args.name}.png`)
      const result = await runRunner(ctx.cfg, {
        programPath: programAbs,
        name: args.name,
        outDir: dirAbs,
        formats: args.formats ?? ['glb'],
        render,
        previewPath: previewAbs
      })

      return {
        programPath: toRelForward(projectRoot, programAbs),
        exports: result.exports.map((e) => ({ format: e.format, path: toRelForward(projectRoot, e.path), bytes: e.bytes })),
        preview: result.preview === null ? null : { path: toRelForward(projectRoot, result.preview.path), renderer: result.preview.renderer },
        durationMs: result.durationMs
      }
    }
  })

  registry.register({
    name: 'sand3d_docs',
    description: TOOL_DESCRIPTIONS.sand3d_docs,
    inputSchema: sand3dDocsArgs,
    async run(ctx, args: Sand3dDocsArgs) {
      const docsRoot = path.join(ctx.cfg.sand3dEnvDir, 'docs')
      const rel =
        args.topic === 'api'
          ? 'api.md'
          : args.topic === 'guidelines'
            ? 'guidelines.md'
            : args.guide !== undefined
              ? `guides/${args.guide}.md`
              : 'guides/index.md'
      const doc = readVendoredDoc({
        docsRoot,
        rel,
        errorCode: ErrorCode.Sand3dDocsMissing,
        missingLabel: 'sand3d vendored 文档缺失',
        hint() {
          if (args.topic !== 'guides') return ''
          try {
            const guidesDir = path.join(docsRoot, 'guides')
            return ` 可选篇目: ${readdirSync(guidesDir).filter((f) => f.endsWith('.md') && f !== 'index.md').map((f) => f.replace(/\.md$/, '')).join(', ')}`
          } catch {
            // guides 目录缺失：hint 保持空
            return ''
          }
        }
      })
      return {
        topic: args.topic,
        guide: args.guide ?? null,
        path: doc.rel,
        content: doc.content,
        truncated: doc.truncated
      }
    }
  })
}
