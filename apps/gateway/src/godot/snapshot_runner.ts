/**
 * viewer 快照进程执行：独立 Godot 渲染进程加载场景/资产 → 智能取景 → viewport 抓帧 → PNG。
 * 渲染分离（PLAN 灵魂机制 3）：看与玩由独立带渲染进程承担，viewer 资产随 gateway 分发
 * （apps/gateway/godot/snapshot/viewer.gd；`-s` 绝对路径已 PoC 实证）。
 * 通道协议：stdout 末段 SNAP_RESULT:{json}（sand3d runner 同款尾部解析收窄，形状违约 fail-fast）；
 * 有界执行复用 exec/bounded（超时按显式 PID 树杀，R6）；主 exe 管道捕获已实证（SNAP_RESULT 可达）。
 * per-project 串行：单点 promise 链，防多 Godot 实例并抢 GPU / 并写导入缓存。
 * GLB 等资产导入前置在工具层 fail-fast（E_SNAPSHOT_NOT_IMPORTED），runner 不做内部 import——
 * 常驻 headless 编辑器持有导入缓存，并发写有竞态。
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import { ErrorCode, GatewayError } from '../errors'
import { resolveGodotExe, runGodot } from './bin'

export type SnapshotKind = 'scene' | 'asset'

export interface SnapshotRunRequest {
  kind: SnapshotKind
  /** 项目内相对路径（不含 res:// 前缀；已过 jail） */
  relPath: string
  /** 快照 PNG 输出绝对路径（监禁内；runner 不做路径裁决） */
  outAbs: string
  /** PNG 长边像素上限（viewer 内等比下采样） */
  maxResolution: number
}

export interface SnapshotRunResult {
  width: number
  height: number
  bytes: number
  durationMs: number
  /** PNG base64（canonical；调用方装配 image payload，形状 SSOT = tools/image.ts） */
  base64: string
}

export interface SnapshotRunnerDeps {
  godotExe?: string
  viewerPath?: string
  timeoutMs?: number
  /** 缺省 runGodot；测试注入 fake（串行队列 / 解析行为单测）。 */
  exec?: typeof runGodot
}

/** viewer 资产绝对路径（src/godot → apps/gateway/godot/snapshot/viewer.gd）。 */
export function viewerScriptPath(): string {
  return path.resolve(import.meta.dir, '..', '..', 'godot', 'snapshot', 'viewer.gd')
}

interface SnapResult {
  ok: boolean
  msg: string
  w: number
  h: number
}

/** stdout 尾部 SNAP_RESULT 解析收窄；无标记或形状违约 → null（无有效结果）。 */
export function parseSnapResult(stdout: string): SnapResult | null {
  const idx = stdout.lastIndexOf('SNAP_RESULT:')
  if (idx < 0) return null
  try {
    const raw: unknown = JSON.parse(stdout.slice(idx + 'SNAP_RESULT:'.length).trim())
    if (typeof raw !== 'object' || raw === null) return null
    const o = raw as Record<string, unknown>
    if (typeof o['ok'] !== 'boolean' || typeof o['msg'] !== 'string') return null
    if (typeof o['w'] !== 'number' || typeof o['h'] !== 'number' || !Number.isInteger(o['w']) || !Number.isInteger(o['h'])) return null
    return { ok: o['ok'], msg: o['msg'], w: o['w'], h: o['h'] }
  } catch {
    return null
  }
}

const DEFAULT_TIMEOUT_MS = 45_000

/** per-project 串行闸：同一项目的快照排队执行；前序失败不阻断后续（链上恢复）。 */
const queues = new Map<string, Promise<unknown>>()
function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve()
  const next = prev.then(task, task)
  queues.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

/** 有界执行 viewer：装配 CLI（off-screen + borderless）→ 解析 SNAP_RESULT → 读盘 → 结果。 */
async function runSnapshotInner(cfg: GatewayConfig, req: SnapshotRunRequest, deps: SnapshotRunnerDeps): Promise<SnapshotRunResult> {
  const exec = deps.exec ?? runGodot
  // fake exec 注入时无需 exe 语义（跳过真实解析）；真实路径恒走 resolveGodotExe fail-fast
  const godotExe = deps.godotExe ?? (deps.exec !== undefined ? '' : resolveGodotExe(cfg))
  const viewerPath = deps.viewerPath ?? viewerScriptPath()
  if (!existsSync(viewerPath)) {
    throw new GatewayError(ErrorCode.Internal, `viewer 资产缺失: ${viewerPath}`)
  }
  const run = await exec(
    godotExe,
    [
      '--path',
      cfg.activeProjectPath,
      '-s',
      viewerPath,
      '--borderless',
      '--position',
      '4000,4000',
      '--',
      req.kind,
      req.relPath,
      req.outAbs,
      String(req.maxResolution)
    ],
    { timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS }
  )
  const result = parseSnapResult(run.stdout)
  if (result === null) {
    throw new GatewayError(ErrorCode.SnapshotFailed, `快照渲染进程无有效结果（exit ${String(run.code)}）`, {
      stdoutTail: run.stdout.slice(-600),
      stderrTail: run.stderr.slice(-600)
    })
  }
  if (!result.ok) {
    if (run.code === 3) {
      throw new GatewayError(ErrorCode.SnapshotEmpty, `无可渲染内容: ${req.relPath}（${result.msg}）`)
    }
    throw new GatewayError(ErrorCode.SnapshotFailed, `快照渲染失败: ${result.msg}`, { exit: run.code, resPath: req.relPath })
  }
  if (!existsSync(req.outAbs)) {
    throw new GatewayError(ErrorCode.SnapshotFailed, `快照 PNG 未落盘: ${req.outAbs}（viewer 报成功但文件缺失）`)
  }
  const buf = await readFile(req.outAbs)
  return {
    width: result.w,
    height: result.h,
    bytes: buf.byteLength,
    durationMs: run.durationMs,
    base64: buf.toString('base64')
  }
}

/** 快照执行入口（per-project 串行）。 */
export function runSnapshot(cfg: GatewayConfig, req: SnapshotRunRequest, deps: SnapshotRunnerDeps = {}): Promise<SnapshotRunResult> {
  return enqueue(cfg.activeProjectPath, () => runSnapshotInner(cfg, req, deps))
}
