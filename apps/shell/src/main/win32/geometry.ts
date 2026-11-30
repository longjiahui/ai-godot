/**
 * Win32 窗口收编相关常量与纯函数。
 * 不依赖 electron / koffi，全部可单测。
 */

import type { StageRect } from '../../shared/ipc'

// ---- GetWindowLong / SetWindowLong 参数 ----
export const GWL_STYLE = -16
export const GWL_EXSTYLE = -20

// ---- GetWindow 参数 ----
export const GW_OWNER = 4

// ---- ShowWindow 命令 ----
export const SW_HIDE = 0
export const SW_SHOW = 5

// ---- SetWindowPos 标志 ----
export const SWP_NOSIZE = 0x0001
export const SWP_NOMOVE = 0x0002
export const SWP_NOZORDER = 0x0004
export const SWP_NOACTIVATE = 0x0010
export const SWP_FRAMECHANGED = 0x0020
export const SWP_SHOWWINDOW = 0x0040
export const SWP_HIDEWINDOW = 0x0080

// ---- 窗口样式（GWL_STYLE）----
export const WS_CHILD = 0x40000000
export const WS_VISIBLE = 0x10000000
export const WS_POPUP = 0x80000000
export const WS_DLGFRAME = 0x00400000
export const WS_CAPTION = 0x00c00000
export const WS_SYSMENU = 0x00080000
export const WS_THICKFRAME = 0x00040000
export const WS_MINIMIZEBOX = 0x00020000
export const WS_MAXIMIZEBOX = 0x00010000

// ---- 扩展样式（GWL_EXSTYLE）----
export const WS_EX_DLGMODALFRAME = 0x00000001
export const WS_EX_TOPMOST = 0x00000008
export const WS_EX_TOOLWINDOW = 0x00000080
export const WS_EX_WINDOWEDGE = 0x00000100
export const WS_EX_APPWINDOW = 0x00040000

/** 收编时从 GWL_STYLE 剥离的位：标题栏 / 边框 / 系统菜单 / 弹窗形态，全部换成 WS_CHILD。 */
export const STRIP_STYLE_FLAGS =
  WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_POPUP | WS_DLGFRAME

/** 收编时从 GWL_EXSTYLE 剥离的位：任务栏条目 / 置顶 / 边框装饰。 */
export const STRIP_EX_STYLE_FLAGS =
  WS_EX_APPWINDOW | WS_EX_TOPMOST | WS_EX_WINDOWEDGE | WS_EX_DLGMODALFRAME | WS_EX_TOOLWINDOW

/** LONG_PTR 高位安全地按无符号 32 位样式值处理。 */
export function toUnsigned32(v: number): number {
  return v >>> 0
}

/**
 * 由当前样式计算收编后的子窗口样式：
 * - 剥离标题栏/边框/弹窗位，加 WS_CHILD | WS_VISIBLE（任务栏无独立窗的关键是 WS_CHILD）；
 * - 扩展样式剥离 APPWINDOW/TOPMOST/装饰位。
 */
export function computeChildStyles(
  style: number,
  exStyle: number
): { style: number; exStyle: number } {
  return {
    style: ((style & ~STRIP_STYLE_FLAGS) | WS_CHILD | WS_VISIBLE) >>> 0,
    exStyle: (exStyle & ~STRIP_EX_STYLE_FLAGS) >>> 0
  }
}

export interface PhysicalRect {
  x: number
  y: number
  width: number
  height: number
}

export interface DipPoint {
  x: number
  y: number
}

/**
 * 占位 div 的 DIP 矩形 → 屏幕物理像素矩形。
 *
 * 官方 --wid 收编的窗口是 owned 顶层窗口（非 WS_CHILD），SetWindowPos 的 x/y
 * 是屏幕物理坐标，因此要加上窗口内容区在屏幕上的 DIP 原点再乘 DPI 缩放。
 */
export function stageToPhysical(rect: StageRect, contentOrigin: DipPoint, scaleFactor: number): PhysicalRect {
  const s = scaleFactor > 0 && Number.isFinite(scaleFactor) ? scaleFactor : 1
  return {
    x: Math.round((contentOrigin.x + rect.x) * s),
    y: Math.round((contentOrigin.y + rect.y) * s),
    width: Math.max(1, Math.round(rect.width * s)),
    height: Math.max(1, Math.round(rect.height * s))
  }
}

/** 占位矩形是否达到可收编的最小尺寸（避免把游戏窗口压成 0×0）。 */
export function isStageRectUsable(rect: StageRect): boolean {
  return rect.width >= 16 && rect.height >= 16 && Number.isFinite(rect.x) && Number.isFinite(rect.y)
}
