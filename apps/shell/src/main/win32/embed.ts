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
import { SWP_NOACTIVATE, SWP_NOZORDER, isStageRectUsable } from './geometry'
import type { RectScheduler } from './rect-scheduler'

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

/** 把被收编窗口放置到占位 div 当前对应的屏幕物理矩形（--wid 窗口是 owned 顶层窗口）。
 * 实际手术经 RectScheduler 在 worker 线程执行（SetWindowPos 同步跨进程消息永不阻塞主泵）。
 * DIP→物理换算单点走 `screen.dipToScreenRect`（逐显示器 DPI 的权威语义）：手工
 * dip×factor 在多显示器虚拟桌面 DIP 坐标系下会双计副屏物理原点——跨屏拖动后游戏
 * 窗口系统性偏移的根因（1080p→4K 实测移除）。 */
function applyStageRect(hwnd: number, win: BrowserWindow, rect: StageRect, rects: RectScheduler): void {
  const bounds = win.getContentBounds()
  const dipRect = { x: bounds.x + rect.x, y: bounds.y + rect.y, width: rect.width, height: rect.height }
  const phys = screen.dipToScreenRect(win, dipRect)
  rects.place(hwnd, phys.x, phys.y, phys.width, phys.height, SWP_NOZORDER | SWP_NOACTIVATE)
}

export interface EmbedControllerDeps {
  win: BrowserWindow
  /** parentHwnd 由控制器传入：--wid 收编需要 Electron 主窗口 HWND */
  launch: (parentHwnd: number, target: PlayTarget) => GodotLaunch
  /** 窗口手术调度器（worker 线程执行 FFI） */
  rects: RectScheduler
  /** 向 renderer 推送生命周期事件 */
  onEvent: (ev: ShellEvent) => void
}

/** 收编目标：官方 demo（M0 回归）/ 项目实机试玩（恒本窗项目）/ 项目内指定场景（场景预览）。 */
export type PlayTarget =
  | { kind: 'demo' }
  | { kind: 'project'; projectPath: string }
  | { kind: 'project-scene'; projectPath: string; scenePath: string }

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

  async embed(target: PlayTarget = { kind: 'demo' }): Promise<EmbedResult> {
    this.stopChild('restart')
    const electronHwnd = getElectronHwnd(this.deps.win)
    const launched = this.deps.launch(electronHwnd, target)
    this.child = launched.child
    this.pid = launched.pid
    this.mode = 'none'
    this.hwnd = null
    launched.child.on('exit', (code) => this.handleExit(launched.pid, code))

    try {
      // 官方 --wid 机制：游戏进程自己 parent 到 Electron 窗口，壳侧只等待与同步矩形
      const hwnd = await waitForWindow(launched.pid, electronHwnd)
      if (!user32.isAliveWindow(hwnd)) {
        // 窗口出现即失效（句柄已销毁）：不做任何窗口手术，按官方同款降级浮动。
        // 不掺 IsHungAppWindow：对健康 --wid 窗口可能恒真（DESIGN §4），曾致启动误降级；
        // 真挂起窗口的手术由 rect-worker + 调度器超时重建兜底，主进程不受阻塞。
        throw new ServiceError(ErrorCode.EmbedFailed, `窗口出现即失效（句柄已销毁）: hwnd=${String(hwnd)}`)
      }
      if (this.lastRect && isStageRectUsable(this.lastRect)) {
        applyStageRect(hwnd, this.deps.win, this.lastRect, this.deps.rects)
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
    this.deps.rects.dispose()
  }

  private applyRect(): void {
    const hwnd = this.hwnd
    if (this.mode !== 'embedded' || hwnd === null || !this.lastRect) return
    if (!isStageRectUsable(this.lastRect)) return
    // 无主线程健康守卫：IsHungAppWindow 对健康 --wid 窗口可能恒真（曾致跟随永久停止），
    // 句柄失效检查单点在 rect-worker（IsWindow）；真挂起窗口由调度器超时重建兜底。
    applyStageRect(hwnd, this.deps.win, this.lastRect, this.deps.rects)
  }

  private handleExit(pid: number, code: number | null): void {
    const wasCurrent = this.pid === pid
    if (wasCurrent) {
      this.child = null
      this.pid = null
      this.hwnd = null
      this.mode = 'none'
    }
    if (!this.disposed) {
      logger.info('godot exited', { pid, code, stale: !wasCurrent })
      this.deps.onEvent({ type: 'godot-exit', pid, code })
    }
    if (!wasCurrent) {
      // 旧实例的滞后退出事件（重入 embed 先停旧触发）：只广播、不复位状态——
      // 复位会清掉新实例的 child/pid，使其 release() 变 no-op 产生孤儿 Godot；
      // renderer 靠本事件把被顶掉的旧组件相位拉回 idle（互斥语义的 UI 侧收敛）。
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
