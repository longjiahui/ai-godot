import { describe, expect, it } from 'vitest'
import { isTargetWindow, type WindowCandidate } from '../src/main/win32/window-filter'

function candidate(overrides: Partial<WindowCandidate> = {}): WindowCandidate {
  return { hwnd: 1000, pid: 42, visible: true, owner: 0, parent: 0, ...overrides }
}

describe('isTargetWindow', () => {
  it('pid 匹配 + 可见 + 属主匹配 = 命中（--wid owned 窗口）', () => {
    expect(isTargetWindow(candidate({ owner: 777, parent: 777 }), 42, 777)).toBe(true)
  })

  it('顶层浮动窗口：owner=0 时 expectedOwner=0 命中', () => {
    expect(isTargetWindow(candidate(), 42, 0)).toBe(true)
  })

  it('pid 不匹配 = 不命中', () => {
    expect(isTargetWindow(candidate({ pid: 43 }), 42, 0)).toBe(false)
  })

  it('不可见窗口 = 不命中', () => {
    expect(isTargetWindow(candidate({ visible: false }), 42, 0)).toBe(false)
  })

  it('属主不匹配 = 不命中', () => {
    expect(isTargetWindow(candidate({ owner: 999 }), 42, 0)).toBe(false)
    expect(isTargetWindow(candidate({ owner: 0 }), 42, 777)).toBe(false)
    expect(isTargetWindow(candidate({ owner: 888 }), 42, 777)).toBe(false)
  })

  it('pid 为 -1 的占位记录只对 -1 查询命中', () => {
    expect(isTargetWindow(candidate({ pid: -1 }), -1, 0)).toBe(true)
    expect(isTargetWindow(candidate({ pid: -1 }), 42, 0)).toBe(false)
  })
})
