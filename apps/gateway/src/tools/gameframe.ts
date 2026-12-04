/**
 * game_frame：运行帧自检编排（run_project → poll game_capture_ready → take_screenshot(source=game)
 * → stop_project）。上游契约（vendored screenshot-testing.md）：
 *   - capture_ready 仅在 project_run 驱动的 play 周期翻转（手动 F5 被显式忽略），是确定性就绪信号；
 *   - 每次新 run 轮换 token → 编排闭环内完成截图；失败路径 finally 必 stop 收敛（不留 running）。
 * 与壳内实机试玩（embed 收编）互不影响：经编辑器 project_run 独立短暂运行（普通窗口、未收编，
 * 任务栏短暂出现属预期边界）。headless 编辑器 + project_run 的可运行性已由 R2 实验实证
 * （2026-12-04：%TEMP% 全链 PASS，game helper live + 真实像素）。
 * 图像交付同 snapshot：结果带 image{data,mediaType}，两面投影形状 SSOT = tools/image.ts。
 */

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { ErrorCode, GatewayError, describeError } from '../errors'
import { ensureMetaArea } from '../fs/meta-area'
import { logger } from '../logger'
import type { Runtime } from '../runtime'
import { isCanonicalBase64, type SnapshotImage } from './image'
import type { ToolRegistry } from './registry'
import { TOOL_DESCRIPTIONS, gameFrameArgs, type GameFrameArgs } from './schemas'

const POLL_INTERVAL_MS = 500
const READY_TIMEOUT_MS = 30_000
const RUN_TIMEOUT_MS = 20_000
const CAPTURE_TIMEOUT_MS = 40_000
const STOP_TIMEOUT_MS = 15_000
const MAX_POLL_ERRORS = 5

/** supervisor.call 的最小结构面（注入可 fake）。 */
export type SupervisorCall = (command: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<{ data: unknown; readiness: string }>

export interface GameFrameToolResult {
  path: string
  width: number
  height: number
  bytes: number
  durationMs: number
  /** includeImage=false 时为 null。 */
  image: SnapshotImage | null
  /** 上游如实标注：捕获到的是早于最新呈现帧的旧帧（首帧竞态窗口）。 */
  staleFrame: boolean
}

export interface GameFrameToolDeps {
  call?: SupervisorCall
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

function toRelForward(projectRoot: string, abs: string): string {
  return path.relative(projectRoot, abs).split(path.sep).join('/')
}

/**
 * 编辑器状态 → 运行帧判定。上游形状：`is_playing`/`game_capture_ready` 在**顶层**
 * （legacy 直挂）；`game_status` 对象内是镜像字段 `active`/`ready`。两面都读（顶层优先，
 * game_status 兜底），任一为 true 即成立——优先读内层是实测踩过的解析坑。
 */
function readState(data: unknown): { isPlaying: boolean; captureReady: boolean } {
  if (typeof data !== 'object' || data === null) return { isPlaying: false, captureReady: false }
  const o = data as Record<string, unknown>
  const game = (typeof o['game_status'] === 'object' && o['game_status'] !== null ? o['game_status'] : {}) as Record<string, unknown>
  return {
    isPlaying: o['is_playing'] === true || game['active'] === true,
    captureReady: o['game_capture_ready'] === true || game['ready'] === true
  }
}

export function registerGameFrameTool(registry: ToolRegistry, runtime: Runtime, deps: GameFrameToolDeps = {}): void {
  const call = deps.call ?? ((command, params, timeoutMs) => runtime.supervisor.call(command, params, timeoutMs))
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now

  registry.register({
    name: 'game_frame',
    description: TOOL_DESCRIPTIONS.game_frame,
    inputSchema: gameFrameArgs,
    async run(ctx, args: GameFrameArgs) {
      const started = now()
      const projectRoot = ctx.activeProject.path
      const maxResolution = args.maxResolution ?? 768
      const includeImage = args.includeImage ?? true
      if (!runtime.supervisor.status().running) {
        throw new GatewayError(ErrorCode.GameFrameRunFailed, 'headless 编辑器未运行（先 editor_start）')
      }

      // 1. run（autosave=false：MCP 场景内存态改动不落盘，上游 live-smoke 卫生约定）
      try {
        await call('run_project', { mode: 'current', autosave: false }, RUN_TIMEOUT_MS)
      } catch (e) {
        throw new GatewayError(ErrorCode.GameFrameRunFailed, `运行启动失败: ${describeError(e).message}（当前场景可运行？编辑器就绪？）`)
      }

      // 2. poll（capture_ready 是唯一确定性就绪信号，不 sleep-and-pray）
      const deadline = now() + READY_TIMEOUT_MS
      let ready = false
      let consecutiveErrors = 0
      let lastError = ''
      let sawPlaying = false
      while (now() < deadline) {
        await sleep(POLL_INTERVAL_MS)
        try {
          const res = await call('get_editor_state', {}, 10_000)
          consecutiveErrors = 0
          const st = readState(res.data)
          logger.debug('game_frame poll', { state: JSON.stringify(res.data).slice(0, 600) })
          if (st.isPlaying) sawPlaying = true
          if (st.isPlaying && st.captureReady) {
            ready = true
            break
          }
          // 曾在玩但已退出：游戏启动即崩，等不到 capture_ready
          if (sawPlaying && !st.isPlaying) {
            lastError = '游戏提前退出（启动即崩？logs_read source=game 查看输出）'
            break
          }
        } catch (e) {
          consecutiveErrors++
          lastError = describeError(e).message
          if (consecutiveErrors > MAX_POLL_ERRORS) break
        }
      }

      // 3. capture（finally 必 stop：失败路径同样收敛，不留 running）
      let result: GameFrameToolResult | null = null
      let captureError: GatewayError | null = null
      if (!ready) {
        captureError = new GatewayError(
          ErrorCode.GameFrameNotReady,
          `game capture 未就绪（${lastError === '' ? '超时' : lastError}）；排查：项目 autoload 含 _mcp_game_helper？游戏是否崩溃（logs_read source=game）？`
        )
      } else {
        try {
          const shot = await call('take_screenshot', { source: 'game', max_resolution: maxResolution }, CAPTURE_TIMEOUT_MS)
          const d = (typeof shot.data === 'object' && shot.data !== null ? shot.data : {}) as Record<string, unknown>
          const b64 = d['image_base64']
          const w = d['width']
          const h = d['height']
          if (typeof b64 !== 'string' || !isCanonicalBase64(b64) || typeof w !== 'number' || typeof h !== 'number') {
            captureError = new GatewayError(
              ErrorCode.GameFrameCaptureEmpty,
              `捕获无有效图像（keys=${Object.keys(d).join(',')}）——headless 渲染缺失或首帧未呈现，重试一次`
            )
          } else {
            const dir = ensureMetaArea(projectRoot, 'snapshots')
            const outAbs = path.join(dir, `gameframe-${Date.now()}.png`)
            writeFileSync(outAbs, Buffer.from(b64, 'base64'))
            const image: SnapshotImage | null = includeImage ? { data: b64, mediaType: 'image/png' } : null
            result = {
              path: toRelForward(projectRoot, outAbs),
              width: w,
              height: h,
              bytes: Buffer.byteLength(b64, 'base64'),
              durationMs: now() - started,
              image,
              staleFrame: d['stale_frame'] === true
            }
          }
        } catch (e) {
          captureError =
            e instanceof GatewayError
              ? e
              : new GatewayError(ErrorCode.GameFrameCaptureEmpty, `捕获失败: ${describeError(e).message}`)
        }
      }

      let stopNote = ''
      try {
        await call('stop_project', {}, STOP_TIMEOUT_MS)
      } catch (e) {
        stopNote = `；stop_project 失败（${describeError(e).message}），请 editor_call stop_project 手动收敛`
      }

      if (captureError !== null) {
        throw new GatewayError(captureError.code, captureError.message + stopNote, captureError.details)
      }
      if (result === null) {
        throw new GatewayError(ErrorCode.GameFrameCaptureEmpty, `捕获异常（无结果）${stopNote}`)
      }
      return stopNote === '' ? result : { ...result, stopNote }
    }
  })
}
