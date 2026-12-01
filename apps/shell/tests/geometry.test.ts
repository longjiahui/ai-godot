import { describe, expect, it } from 'vitest'
import { isStageRectUsable } from '../src/main/win32/geometry'
import type { StageRect } from '../src/shared/ipc'

describe('isStageRectUsable', () => {
  it('小于 16px 视为不可用', () => {
    expect(isStageRectUsable({ x: 0, y: 0, width: 15, height: 100 })).toBe(false)
    expect(isStageRectUsable({ x: 0, y: 0, width: 100, height: 16 })).toBe(true)
  })

  it('非有限坐标视为不可用', () => {
    expect(isStageRectUsable({ x: Number.NaN, y: 0, width: 100, height: 100 })).toBe(false)
  })
})
