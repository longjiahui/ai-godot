/**
 * Win32 窗口收编相关常量与纯函数。
 * 不依赖 electron / koffi，全部可单测。
 *
 * 注意：DIP→物理像素换算不在此实现——单点走 Electron `screen.dipToScreenRect(win, rect)`
 * （Win32 逐显示器 DPI 的权威语义，见 embed.applyStageRect）。手工 dip×factor 在多显示器
 * 虚拟桌面 DIP 坐标系下会双计副屏物理原点（DIP 坐标以主显示器为锚），跨屏拖动后游戏
 * 窗口系统性偏移——1080p→4K 实测确认后移除，勿再手工换算。
 */

import type { StageRect } from '../../shared/ipc'

// ---- GetWindow 参数 ----
export const GW_OWNER = 4

// ---- SetWindowPos 标志 ----
export const SWP_NOZORDER = 0x0004
export const SWP_NOACTIVATE = 0x0010

/** 占位矩形是否达到可收编的最小尺寸（避免把游戏窗口压成 0×0）。 */
export function isStageRectUsable(rect: StageRect): boolean {
  return rect.width >= 16 && rect.height >= 16 && Number.isFinite(rect.x) && Number.isFinite(rect.y)
}
