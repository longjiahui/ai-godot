import { describe, expect, it } from 'vitest'
import { createStageRectGate } from '../src/main/win32/stage-gate'
import type { StageRectReport } from '../src/shared/ipc'

function report(streamId: string, seq: number): StageRectReport {
  return { streamId, seq, rect: { x: seq, y: 0, width: 640, height: 360 } }
}

describe('createStageRectGate（传输端时序门）', () => {
  it('合法且 seq 更新的消息放行并返回 rect', () => {
    const gate = createStageRectGate()
    expect(gate.accept(report('s1', 1))).toEqual({ x: 1, y: 0, width: 640, height: 360 })
    expect(gate.accept(report('s1', 2))).toEqual({ x: 2, y: 0, width: 640, height: 360 })
  })

  it('重放（seq 相同）与乱序（seq 回退）一律丢弃', () => {
    const gate = createStageRectGate()
    gate.accept(report('s1', 5))
    expect(gate.accept(report('s1', 5))).toBeNull()
    expect(gate.accept(report('s1', 4))).toBeNull()
    expect(gate.accept(report('s1', 6))).not.toBeNull()
  })

  it('流间游标独立：新流 seq=0 照常放行', () => {
    const gate = createStageRectGate()
    gate.accept(report('s1', 100))
    expect(gate.accept(report('s2', 0))).not.toBeNull()
  })

  it('形状非法的载荷丢弃（守卫单点在 shared/ipc）', () => {
    const gate = createStageRectGate()
    expect(gate.accept(null)).toBeNull()
    expect(gate.accept({ rect: { x: 0, y: 0, width: 1, height: 1 } })).toBeNull()
    expect(gate.accept({ streamId: 's1', seq: 1.5, rect: { x: 0, y: 0, width: 1, height: 1 } })).toBeNull()
    expect(gate.accept({ streamId: 's1', seq: 1, rect: { x: 0, y: 0, width: 1 } })).toBeNull()
  })

  it('超限驱逐最旧流；被驱逐流重新出现时按新流接受（游标随驱逐清零）', () => {
    const gate = createStageRectGate(2)
    gate.accept(report('old', 1))
    gate.accept(report('mid', 1))
    gate.accept(report('new', 1)) // 触发驱逐：old（seq 最小）出表
    gate.accept(report('mid', 2))
    gate.accept(report('new', 2))
    // old 流被驱逐后游标清零：任何 seq 均接受（游标不残留跨世代误杀）
    expect(gate.accept(report('old', 0))).not.toBeNull()
  })
})
