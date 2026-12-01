/**
 * fs watch 纯逻辑单测：isIgnoredChange 过滤（点开头/node_modules 忽略、溢出空事件放行）
 * + createFsChangeCoalescer 合并去抖（trailing 防抖合并风暴、maxWait 兜底、dispose 停止）。
 * 计时器用注入 harness（真实时钟零等待，确定性断言）。
 */
import { describe, expect, it } from 'vitest'
import { createFsChangeCoalescer, isIgnoredChange } from '../src/main/fs/watch'

describe('isIgnoredChange', () => {
  it('普通项目文件放行（含反斜杠相对路径）', () => {
    expect(isIgnoredChange('main.tscn')).toBe(false)
    expect(isIgnoredChange('scenes\\main.tscn')).toBe(false)
    expect(isIgnoredChange('assets/sprites/x.png')).toBe(false)
  })

  it('点开头目录与文件忽略（任意层级；.godot/.git/.anfogame 均属点开头）', () => {
    expect(isIgnoredChange('.godot/editor/cache.cfg')).toBe(true)
    expect(isIgnoredChange('.git/HEAD')).toBe(true)
    expect(isIgnoredChange('.anfogame/project.json')).toBe(true)
    expect(isIgnoredChange('src/.hidden')).toBe(true)
    expect(isIgnoredChange('.hidden.txt')).toBe(true)
  })

  it('node_modules 忽略（任意层级）', () => {
    expect(isIgnoredChange('node_modules/pkg/index.js')).toBe(true)
    expect(isIgnoredChange('a/node_modules/b.js')).toBe(true)
  })

  it('空/null（缓冲溢出）放行自愈', () => {
    expect(isIgnoredChange(null)).toBe(false)
    expect(isIgnoredChange('')).toBe(false)
  })
})

/* ----------------------------- 计时器 harness ----------------------------- */

interface FakeTimer {
  ms: number
  cb: () => void
  cleared: boolean
}

function harness(): {
  setTimer: (ms: number, cb: () => void) => unknown
  clearTimer: (handle: unknown) => void
  /** 推进虚拟时钟：触发所有到期且未清除的计时器（触发顺序 = 创建顺序） */
  advance: (elapsedTotalMs: number) => void
  pending: () => FakeTimer[]
} {
  const timers: FakeTimer[] = []
  let clock = 0
  return {
    setTimer: (ms, cb) => {
      const t: FakeTimer = { ms: clock + ms, cb, cleared: false }
      timers.push(t)
      return t
    },
    clearTimer: (handle) => {
      ;(handle as FakeTimer).cleared = true
    },
    advance: (elapsedTotalMs) => {
      const target = clock + elapsedTotalMs
      while (clock < target) {
        clock += 1
        for (const t of timers) {
          if (!t.cleared && t.ms === clock) {
            t.cleared = true
            t.cb()
          }
        }
      }
    },
    pending: () => timers.filter((t) => !t.cleared)
  }
}

describe('createFsChangeCoalescer', () => {
  it('写入风暴合并为一次触发（trailing 防抖）', () => {
    const h = harness()
    let fires = 0
    const c = createFsChangeCoalescer({ coalesceMs: 500, maxWaitMs: 2000, fire: () => (fires += 1), setTimer: h.setTimer, clearTimer: h.clearTimer })

    c.change()
    h.advance(300)
    c.change()
    h.advance(300) // t=600：第二个 trailing（t=800 到期）未到，maxWait（t=2000）未到
    expect(fires).toBe(0)
    h.advance(200) // t=800：trailing 到期，合并后单次触发
    expect(fires).toBe(1)
    expect(h.pending()).toHaveLength(0)
    c.dispose()
  })

  it('maxWait 兜底：持续写入不无限推迟', () => {
    const h = harness()
    let fires = 0
    const c = createFsChangeCoalescer({ coalesceMs: 500, maxWaitMs: 2000, fire: () => (fires += 1), setTimer: h.setTimer, clearTimer: h.clearTimer })

    // 每 400ms 一次变更：trailing 恒被重排，maxWait（首个变更起 2000ms）必须触发
    for (let t = 0; t < 2000; t += 400) {
      c.change()
      h.advance(400)
    }
    expect(fires).toBe(1)
    expect(h.pending()).toHaveLength(0)
    c.dispose()
  })

  it('dispose 后不再触发且计时器清空', () => {
    const h = harness()
    let fires = 0
    const c = createFsChangeCoalescer({ coalesceMs: 500, maxWaitMs: 2000, fire: () => (fires += 1), setTimer: h.setTimer, clearTimer: h.clearTimer })

    c.change()
    c.dispose()
    expect(h.pending()).toHaveLength(0)
    h.advance(10_000)
    expect(fires).toBe(0)
    c.change() // dispose 后 change 无效
    h.advance(10_000)
    expect(fires).toBe(0)
  })
})
