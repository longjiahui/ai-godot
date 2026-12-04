/**
 * snapshot 工具：独立 Godot 渲染进程对场景/资产出 PNG（viewer.gd 资产 + godot/snapshot_runner）。
 * 路由薄：schema 校验（registry 层）→ jail 监禁（单点）→ runner 执行（per-project 串行）→ 信封返回。
 * 图像交付：includeImage（默认 true）时结果带 image{data,mediaType}——两面投影形状 SSOT =
 * tools/image.ts（MCP face lift 为 image content block；chat face 变换为 Cline SDK parts）。
 * 快照落盘 <项目>/.anfogame/snapshots/（gateway 元数据区，.gdignore 挡 Godot 导入，sand3d 同款）；
 * 资产导入前置 fail-fast（不内部 import，防与常驻 headless 编辑器并发写导入缓存）。
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import { ErrorCode, GatewayError } from '../errors'
import { ensureMetaArea } from '../fs/meta-area'
import { assertInside, assertNotInsideAny } from '../fs/jail'
import { runSnapshot, type SnapshotKind } from '../godot/snapshot_runner'
import type { SnapshotImage } from './image'
import type { ToolContext, ToolRegistry } from './registry'
import {
  TOOL_DESCRIPTIONS,
  snapshotAssetArgs,
  snapshotSceneArgs,
  type SnapshotAssetArgs,
  type SnapshotSceneArgs
} from './schemas'

const RESERVED_PROJECT_DIR = '.anfogame'
const SNAPSHOT_DIR = 'snapshots'
const STEM_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

export interface SnapshotToolResult {
  path: string
  width: number
  height: number
  bytes: number
  durationMs: number
  /** includeImage=false 时为 null（仅回路径省上下文预算）。 */
  image: SnapshotImage | null
}

export interface SnapshotToolDeps {
  /** 缺省走真实 viewer runner；测试注入 fake（覆盖 jail/信封/审计行为）。 */
  runRunner?: typeof runSnapshot
}

function stripResPrefix(p: string): string {
  return p.startsWith('res://') ? p.slice('res://'.length) : p
}

/** 项目内相对路径 → 监禁后的绝对路径（jail 单点复核：拒绝对路径/`..`/符号链接出根/保留目录）。 */
function jailProjectRel(projectRoot: string, rel: string): string {
  const abs = assertInside(projectRoot, path.resolve(projectRoot, rel))
  assertNotInsideAny(abs, [path.join(projectRoot, RESERVED_PROJECT_DIR)])
  return abs
}

function toRelForward(projectRoot: string, abs: string): string {
  return path.relative(projectRoot, abs).split(path.sep).join('/')
}

/** 资产导入预检：缺 <file>.import → E_SNAPSHOT_NOT_IMPORTED（引导 editor_call 刷新导入）。 */
function assertImported(relNorm: string, assetAbs: string): void {
  if (!existsSync(`${assetAbs}.import`)) {
    throw new GatewayError(
      ErrorCode.SnapshotNotImported,
      `资产未导入（缺 ${path.basename(assetAbs)}.import）: ${relNorm}；先 editor_call scan_filesystem（新资产）或 reimport 后重试`
    )
  }
}

/** 文件名 stem → 快照基名（非法字符折叠为 '-'；空转 'snapshot'）。 */
function snapshotStem(relNorm: string): string {
  const stem = path.basename(relNorm).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+/, '')
  return STEM_RE.test(stem) ? stem : 'snapshot'
}

async function snapshotRun(
  ctx: ToolContext,
  kind: SnapshotKind,
  rawPath: string,
  maxResolution: number,
  includeImage: boolean,
  runRunner: typeof runSnapshot
): Promise<SnapshotToolResult> {
  const projectRoot = ctx.activeProject.path
  const relNorm = stripResPrefix(rawPath)
  const abs = jailProjectRel(projectRoot, relNorm)
  if (!existsSync(abs)) {
    throw new GatewayError(ErrorCode.BadRequest, `文件不存在: ${relNorm}`)
  }
  if (kind === 'asset') assertImported(relNorm, abs)
  const outAbs = path.join(ensureMetaArea(projectRoot, SNAPSHOT_DIR), `${snapshotStem(relNorm)}-${Date.now()}.png`)
  const r = await runRunner(ctx.cfg, { kind, relPath: relNorm, outAbs, maxResolution })
  const image: SnapshotImage | null = includeImage ? { data: r.base64, mediaType: 'image/png' } : null
  return {
    path: toRelForward(projectRoot, outAbs),
    width: r.width,
    height: r.height,
    bytes: r.bytes,
    durationMs: r.durationMs,
    image
  }
}

export function registerSnapshotTools(registry: ToolRegistry, deps: SnapshotToolDeps = {}): void {
  const runRunner = deps.runRunner ?? runSnapshot

  registry.register({
    name: 'snapshot_scene',
    description: TOOL_DESCRIPTIONS.snapshot_scene,
    inputSchema: snapshotSceneArgs,
    async run(ctx, args: SnapshotSceneArgs) {
      return snapshotRun(ctx, 'scene', args.scenePath, args.maxResolution ?? 768, args.includeImage ?? true, runRunner)
    }
  })

  registry.register({
    name: 'snapshot_asset',
    description: TOOL_DESCRIPTIONS.snapshot_asset,
    inputSchema: snapshotAssetArgs,
    async run(ctx, args: SnapshotAssetArgs) {
      return snapshotRun(ctx, 'asset', args.assetPath, args.maxResolution ?? 768, args.includeImage ?? true, runRunner)
    }
  })
}
