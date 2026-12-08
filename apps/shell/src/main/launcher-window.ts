/**
 * Launcher 窗口单例（常驻托盘生命周期）。
 *
 * 语义：launcher 全程只存在一个窗口实例，X 按钮 = 隐藏到托盘（拦截 close → hide，不销毁），
 * 托盘双击在 show/hide 间切换；仅在应用真正退出（托盘「退出」/ before-quit 置 quitting）时才随
 * quit 真正关闭。打开 workspace 窗 → hideLauncher；关闭最后一个 workspace 窗 → showLauncher
 * （由 index.ts 订阅 companion 生命周期事件驱动）。
 */
import { BrowserWindow } from 'electron'
import { createWindow } from './window'
import { logger } from './logger'

let launcherWin: BrowserWindow | null = null
/** 真正退出中：close→hide 拦截让位于真实关闭（托盘「退出」/ before-quit 时置位）。 */
let quitting = false

/** 标记进入退出流程（幂等）：此后 launcher 的 close 不再被拦截为 hide。 */
export function markQuitting(): void {
  quitting = true
}

/** 取当前 launcher 窗口（可能为 null；只读消费，不触发创建）。 */
export function getLauncherWindow(): BrowserWindow | null {
  return launcherWin !== null && !launcherWin.isDestroyed() ? launcherWin : null
}

/** 确保 launcher 窗口存在（不存在则建窗并挂 hide-on-close），返回单例窗口。 */
function ensureLauncher(): BrowserWindow {
  const existing = getLauncherWindow()
  if (existing !== null) return existing
  const win = createWindow('launcher')
  launcherWin = win
  // X = 隐藏到托盘：拦截 close 为 hide（退出流程中放行真实关闭）
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
    logger.info('launcher hidden to tray')
  })
  win.on('closed', () => {
    if (launcherWin === win) launcherWin = null
  })
  return win
}

/** 显示并聚焦 launcher（不存在则创建——首建交给 ready-to-show 显示，避免白屏闪烁）。 */
export function showLauncher(): void {
  if (quitting) return
  const existing = getLauncherWindow()
  if (existing === null) {
    ensureLauncher()
    return
  }
  if (existing.isMinimized()) existing.restore()
  existing.show()
  existing.focus()
}

/** 隐藏 launcher（存在且可见时）。 */
export function hideLauncher(): void {
  const win = getLauncherWindow()
  if (win !== null && win.isVisible()) win.hide()
}

/** 托盘双击：可见 → 隐藏；隐藏/未建 → 显示。 */
export function toggleLauncher(): void {
  if (quitting) return
  const win = getLauncherWindow()
  if (win !== null && win.isVisible()) win.hide()
  else showLauncher()
}
