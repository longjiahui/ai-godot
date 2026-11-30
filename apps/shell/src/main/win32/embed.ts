/**
 * Win32 窗口收编（官方机制）：pid → parented HWND 等待 → 占位 div 矩形同步。
 *
 * 核心机制（PLAN 灵魂机制 3「仿 Godot 官方 Embed Game」的正解）：
 * 通过 Godot 官方 `--wid <hwnd>` 参数让游戏进程知情配合——窗口由游戏自己创建为
 * Electron 窗口的 child（与编辑器内嵌游戏同款），壳侧不做任何外部样式手术与
 * SetParent（外部强改会导致渲染器不知情，实测黑屏 + 主线程卡死）。
 *
 * 失败预案（PLAN M0）：收编失败时保留 Godot 浮动窗口继续运行（floating 降级），不杀进程、不回退帧流。
 */

import { BrowserWindow, screen } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { ErrorCode, type EmbedResult, type ShellEvent, type StageRect } from '../../shared/ipc'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { GodotLaunch } from '../godot/launcher'
import * as user32 from './user32'
import { SWP_NOACTIVATE, SWP_NOZORDER, isStageRectUsable, stageToPhysical } from './geometry'

const WINDOW_TIMEOUT_MS = 15_000
const POLL_INTERVAL_MS = 150

/** Electron 主窗口的原生 HWND（getNativeWindowHandle 在 Windows 上是 8 字节小端指针）。 */
export function getElectronHwnd(win: BrowserWindow): number {
  const buf = win.getNativeWindowHandle()
  return Number(buf.readBigUInt64LE(0))
}

/** 轮询等待 pid 的、owner 为 expectedOwner 的可见窗口（--wid 收编由游戏进程异步完成）。 */
export async function waitForWindow(
  pid: number,
  expectedOwner: number,
  timeoutMs = WINDOW_TIMEOUT_MS,
  intervalMs = POLL_INTERVAL_MS
): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const hwnd = user32.findWindowByPid(pid, expectedOwner)
    if (hwnd !== null) return hwnd
    if (Date.now() >= deadline) {
      throw new ServiceError(
        ErrorCode.GodotWindowTimeout,
        `等待 pid=${pid} 的窗口（owner=${expectedOwner}）超时（${String(timeoutMs)}ms）`
      )
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
  }
}

/** 把被收编窗口放置到占位 div 当前对应的屏幕物理矩形（--wid 窗口是 owned 顶层窗口）。 */
export function applyStageRect(hwnd: number, win: BrowserWindow, rect: StageRect): void {
  const bounds = win.getContentBounds()
  const display = screen.getDisplayMatching(bounds)
  const phys = stageToPhysical(rect, { x: bounds.x, y: bounds.y }, display.scaleFactor)
  user32.placeWindow(hwnd, phys.x, phys.y, phys.width, phys.height, SWP_NOZORDER | SWP_NOACTIVATE)
}

export interface EmbedControllerDeps {
  win: BrowserWindow
  /** parentHwnd 由控制器传入：--wid 收编需要 Electron 主窗口 HWND */
  launch: (parentHwnd: number) => GodotLaunch
  /** 向 renderer 推送生命周期事件 */
  onEvent: (ev: ShellEvent) => void
}

type Mode = 'none' | 'embedded' | 'floating'

/**
 * 收编控制器：持有 Godot 子进程与被收编 HWND 的唯一状态。
 * - embed() 幂等：重入时先停止旧实例；
 * - Godot 进程退出（含用户在游戏内退出）自动复位并通过事件通知 renderer；
 * - release() / dispose() 只按记录的显式 PID 终止进程（R6）。
 */
export class EmbedController {
  private child: ChildProcess | null = null
  private pid: number | null = null
  private hwnd: number | null = null
  private mode: Mode = 'none'
  private lastRect: StageRect | null = null
  private disposed = false

  constructor(private readonly deps: EmbedControllerDeps) {}

  async embed(): Promise<EmbedResult> {
    this.stopChild('restart')
    const electronHwnd = getElectronHwnd(this.deps.win)
    const launched = this.deps.launch(electronHwnd)
    this.child = launched.child
    this.pid = launched.pid
    this.mode = 'none'
    this.hwnd = null
    launched.child.on('exit', (code) => this.handleExit(launched.pid, code))

    try {
      // 官方 --wid 机制：游戏进程自己 parent 到 Electron 窗口，壳侧只等待与同步矩形
      const hwnd = await waitForWindow(launched.pid, electronHwnd)
      if (this.lastRect && isStageRectUsable(this.lastRect)) {
        applyStageRect(hwnd, this.deps.win, this.lastRect)
      }
      this.hwnd = hwnd
      this.mode = 'embedded'
      this.deps.onEvent({ type: 'embedded', pid: launched.pid, hwnd })
      logger.info('embedded', { pid: launched.pid, hwnd })
      return { mode: 'embedded', pid: launched.pid, hwnd, reason: null }
    } catch (e) {
      // 官方同款降级：浮动窗口。Godot 继续运行（不杀），仅失去壳内收编。
      this.hwnd = null
      this.mode = 'floating'
      const reason = e instanceof ServiceError ? e.code : ErrorCode.EmbedFailed
      logger.warn('embed failed, degrade to floating window', {
        pid: launched.pid,
        reason,
        error: String(e),
        stack: e instanceof Error ? e.stack : undefined
      })
      this.deps.onEvent({ type: 'floating', pid: launched.pid, reason })
      return { mode: 'floating', pid: launched.pid, hwnd: null, reason }
    }
  }

  setStageRect(rect: StageRect): void {
    this.lastRect = rect
    this.applyRect()
  }

  /** 主窗口 resize/move 后重放矩形（move 可能跨显示器，DPI 缩放变化在此收敛）。 */
  reapplyRect(): void {
    this.applyRect()
  }

  release(): void {
    this.stopChild('release')
  }

  dispose(): void {
    this.disposed = true
    this.stopChild('dispose')
  }

  private applyRect(): void {
    const hwnd = this.hwnd
    if (this.mode !== 'embedded' || hwnd === null || !this.lastRect) return
    if (!isStageRectUsable(this.lastRect)) return
    if (!user32.isLiveWindow(hwnd)) return // 窗口已死但 exit 事件尚未到达，交给 handleExit 复位
    try {
      applyStageRect(hwnd, this.deps.win, this.lastRect)
    } catch (e) {
      // 矩形重放失败不吞：记录后保留上次矩形，等下一次 resize/move 收敛
      logger.warn('applyStageRect failed', String(e))
    }
  }

  private handleExit(pid: number, code: number | null): void {
    const wasCurrent = this.pid === pid
    this.child = null
    this.pid = null
    this.hwnd = null
    this.mode = 'none'
    if (!this.disposed) {
      logger.info('godot exited', { pid, code })
      this.deps.onEvent({ type: 'godot-exit', pid, code })
    }
    if (!wasCurrent) {
      // 旧实例的滞后退出事件：状态已指向新实例，只记录不通知
      logger.debug('stale godot exit ignored', { pid, code })
    }
  }

  private stopChild(reason: string): void {
    const child = this.child
    this.child = null
    if (!child) return
    if (child.exitCode === null && child.signalCode === null) {
      child.kill() // Windows 上等价 TerminateProcess；Godot 直启无子进程树
    }
    logger.info('godot stop requested', { reason, pid: child.pid })
  }
}
