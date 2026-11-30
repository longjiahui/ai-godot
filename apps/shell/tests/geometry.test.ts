import { describe, expect, it } from 'vitest'
import {
  WS_CAPTION,
  WS_CHILD,
  WS_EX_APPWINDOW,
  WS_MAXIMIZEBOX,
  WS_MINIMIZEBOX,
  WS_POPUP,
  WS_SYSMENU,
  WS_THICKFRAME,
  WS_VISIBLE,
  computeChildStyles,
  isStageRectUsable,
  stageToPhysical,
  toUnsigned32
} from '../src/main/win32/geometry'
import type { StageRect } from '../src/shared/ipc'

/** Godot 4 默认顶层窗口样式的典型组合（OVERLAPPEDWINDOW | POPUP）。 */
const GODOT_STYLE =
  WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_POPUP

describe('toUnsigned32', () => {
  it('把带符号 32 位值还原为无符号表示', () => {
    expect(toUnsigned32(-2147483648)).toBe(0x80000000)
    expect(toUnsigned32(0x40000000)).toBe(0x40000000)
  })
})

describe('computeChildStyles', () => {
  it('剥离边框/标题栏/弹窗位并加上 WS_CHILD | WS_VISIBLE', () => {
    const { style } = computeChildStyles(GODOT_STYLE, 0)
    expect(style & WS_CHILD).toBe(WS_CHILD)
    expect(style & WS_VISIBLE).toBe(WS_VISIBLE)
    expect(style & WS_CAPTION).toBe(0)
    expect(style & WS_THICKFRAME).toBe(0)
    expect(style & WS_SYSMENU).toBe(0)
    expect(style & WS_MINIMIZEBOX).toBe(0)
    expect(style & WS_MAXIMIZEBOX).toBe(0)
    expect(style & WS_POPUP).toBe(0)
  })

  it('剥离 WS_EX_APPWINDOW 等扩展位', () => {
    const { exStyle } = computeChildStyles(0, WS_EX_APPWINDOW | 0x100)
    expect(exStyle & WS_EX_APPWINDOW).toBe(0)
    expect(exStyle & 0x100).toBe(0)
  })

  it('保留与本机收编无关的样式位', () => {
    const keep = 0x00000002 // WS_HSCROLL
    const { style } = computeChildStyles(GODOT_STYLE | keep, 0)
    expect(style & keep).toBe(keep)
  })
})

describe('stageToPhysical', () => {
  const rect: StageRect = { x: 12, y: 8, width: 640, height: 360 }
  const origin = { x: 100, y: 50 }

  it('scale=1 时加内容区原点后按 DIP 取整', () => {
    expect(stageToPhysical(rect, origin, 1)).toEqual({ x: 112, y: 58, width: 640, height: 360 })
  })

  it('scale=1.5 时乘以缩放并取整', () => {
    expect(stageToPhysical(rect, origin, 1.5)).toEqual({ x: 168, y: 87, width: 960, height: 540 })
  })

  it('非法 scale 按无缩放处理', () => {
    expect(stageToPhysical(rect, origin, 0)).toEqual({ x: 112, y: 58, width: 640, height: 360 })
    expect(stageToPhysical(rect, origin, Number.NaN)).toEqual({ x: 112, y: 58, width: 640, height: 360 })
  })

  it('尺寸下限为 1 物理像素', () => {
    expect(stageToPhysical({ x: 0, y: 0, width: 0.2, height: 0.1 }, origin, 1).width).toBe(1)
    expect(stageToPhysical({ x: 0, y: 0, width: 0.2, height: 0.1 }, origin, 1).height).toBe(1)
  })
})

describe('isStageRectUsable', () => {
  it('小于 16px 视为不可用', () => {
    expect(isStageRectUsable({ x: 0, y: 0, width: 15, height: 100 })).toBe(false)
    expect(isStageRectUsable({ x: 0, y: 0, width: 100, height: 16 })).toBe(true)
  })

  it('非有限坐标视为不可用', () => {
    expect(isStageRectUsable({ x: Number.NaN, y: 0, width: 100, height: 100 })).toBe(false)
  })
})
