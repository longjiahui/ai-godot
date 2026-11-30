/**
 * Win32 窗口收编相关常量与纯函数。
 * 不依赖 electron / koffi，全部可单测。
 */

import type { StageRect } from '../../shared/ipc'

// ---- GetWindow 参数 ----
export const GW_OWNER = 4

// ---- SetWindowPos 标志 ----
export const SWP_NOZORDER = 0x0004
export const SWP_NOACTIVATE = 0x0010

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
