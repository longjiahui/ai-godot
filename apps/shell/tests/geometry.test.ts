import { describe, expect, it } from 'vitest'
import { isStageRectUsable, stageToPhysical } from '../src/main/win32/geometry'
import type { StageRect } from '../src/shared/ipc'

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
