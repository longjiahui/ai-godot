import { describe, expect, it } from 'vitest'
import { createElementFollower, type StageSource } from '../src/renderer/src/stage/stage-follow'
import type { StageRectReport } from '../src/shared/ipc'

/** 帧调度假实现：手动 pump 驱动，可断言排队句柄。 */
function createFakeFrames() {
  const queue: Array<{ handle: number; cb: () => void }> = []
  let nextHandle = 1
  return {
    raf(cb: () => void): number {
      const handle = nextHandle++
      queue.push({ handle, cb })
      return handle
    },
    cancelRaf(handle: number): void {
      const index = queue.findIndex((frame) => frame.handle === handle)
      if (index >= 0) queue.splice(index, 1)
    },
    pump(): void {
      const frame = queue.shift()
      frame?.cb()
    },
    pending(): number {
      return queue.length
    }
  }
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

function fakeElement(box: () => Box, connected = true): StageSource {
  return {
    isConnected: connected,
    getBoundingClientRect: () => box()
  }
}

function box(x: number, y: number, width = 640, height = 360): Box {
  return { x, y, width, height }
}

function assertStrictlyIncreasing(reports: StageRectReport[]): void {
  for (let i = 1; i < reports.length; i++) {
    expect(reports[i]!.seq).toBeGreaterThan(reports[i - 1]!.seq)
  }
}

describe('createElementFollower（帧对齐 trailing 节流）', () => {
  it('首帧必上报（seq=1），矩形不变则不再上报', () => {
    const frames = createFakeFrames()
    const emitted: StageRectReport[] = []
    let current = box(0, 0)
    createElementFollower({
      target: () => fakeElement(() => current),
      emit: (r) => emitted.push(r),
      raf: frames.raf,
      cancelRaf: frames.cancelRaf
    })
    frames.pump()
    expect(emitted).toEqual([{ streamId: expect.any(String), seq: 1, rect: box(0, 0) }])
    frames.pump()
    frames.pump()
    expect(emitted).toHaveLength(1) // 变化门控：静止零上报
  })

  it('连续变化时每帧至多一条、取当帧最新值，末值必达（trailing）', () => {
    const frames = createFakeFrames()
    const emitted: StageRectReport[] = []
    let current = box(0, 0)
    createElementFollower({
      target: () => fakeElement(() => current),
      emit: (r) => emitted.push(r),
      raf: frames.raf,
      cancelRaf: frames.cancelRaf
    })
    // 同一帧内多次变化 → 只有下一次采样看到的值（合并为最新）
    current = box(10, 0)
    current = box(20, 0)
    frames.pump()
    current = box(30, 0)
    frames.pump()
    current = box(40, 0)
    frames.pump()
    expect(emitted.map((r) => r.rect)).toEqual([box(20, 0), box(30, 0), box(40, 0)])
    assertStrictlyIncreasing(emitted) // seq 全局严格递增
    // trailing 必达：最后一次变化在下一次 pump 中交付
    current = box(99, 0)
    frames.pump()
    expect(emitted[emitted.length - 1]?.rect).toEqual(box(99, 0))
  })

  it('亚像素抖动合并：位移小于阈值不上报', () => {
    const frames = createFakeFrames()
    const emitted: StageRectReport[] = []
    let current = box(0, 0)
    createElementFollower({
      target: () => fakeElement(() => current),
      emit: (r) => emitted.push(r),
      raf: frames.raf,
      cancelRaf: frames.cancelRaf
    })
    frames.pump()
    current = box(0.005, 0)
    frames.pump()
    expect(emitted).toHaveLength(1)
  })

  it('目标缺失（null / 已断连）跳过采样且不崩溃，恢复后继续', () => {
    const frames = createFakeFrames()
    const emitted: StageRectReport[] = []
    let target: StageSource | null = null
    createElementFollower({
      target: () => target,
      emit: (r) => emitted.push(r),
      raf: frames.raf,
      cancelRaf: frames.cancelRaf
    })
    frames.pump()
    expect(emitted).toHaveLength(0)
    target = fakeElement(() => box(5, 5))
    frames.pump()
    expect(emitted).toHaveLength(1)
    target = fakeElement(() => box(6, 6), false)
    frames.pump()
    expect(emitted).toHaveLength(1)
  })

  it('stop 后不再采样与上报（幂等）', () => {
    const frames = createFakeFrames()
    const emitted: StageRectReport[] = []
    let current = box(0, 0)
    const follower = createElementFollower({
      target: () => fakeElement(() => current),
      emit: (r) => emitted.push(r),
      raf: frames.raf,
      cancelRaf: frames.cancelRaf
    })
    frames.pump()
    follower.stop()
    follower.stop()
    current = box(50, 50)
    frames.pump()
    expect(emitted).toHaveLength(1)
    expect(frames.pending()).toBe(0)
  })

  it('streamId 恒定、多 follower 共享全局单调 seq（时序保证的源头）', () => {
    const frames = createFakeFrames()
    const emittedA: StageRectReport[] = []
    const emittedB: StageRectReport[] = []
    const elA = fakeElement(() => box(1, 1))
    const elB = fakeElement(() => box(2, 2))
    createElementFollower({ target: () => elA, emit: (r) => emittedA.push(r), raf: frames.raf, cancelRaf: frames.cancelRaf })
    createElementFollower({ target: () => elB, emit: (r) => emittedB.push(r), raf: frames.raf, cancelRaf: frames.cancelRaf })
    frames.pump()
    frames.pump()
    expect(emittedA[0]?.streamId).toBe(emittedB[0]?.streamId)
    expect(emittedA[0]!.seq).toBeLessThan(emittedB[0]!.seq)
  })
})
