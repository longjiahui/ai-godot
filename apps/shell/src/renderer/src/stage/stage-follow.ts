/**
 * ElementFollower：跟随 div 的单一采样口（框架无关，Vue 包装见 useStageFollow）。
 *
 * 本模块零 DOM 全局依赖（无 window/Element 类型）——目标与帧调度均由调用方注入，
 * node 测试环境可注入假实现；DOM 语义的组装单点在 useStageFollow。
 *
 * 节流策略（为什么是节流而不是防抖）：
 * - **帧对齐 trailing 节流**——每动画帧采样一次 getBoundingClientRect，仅矩形变化时
 *   上报（亚像素抖动合并），同帧多次布局变化天然合并为「本帧最新值」；
 * - 防抖会在连续拖动 / 布局动画期间持续推迟上报直到静止，跟随必然断档——不用；
 * - 上报速率上限 = 帧率（60Hz 级），静止时零 IPC（变化门控）。
 *
 * 时序保证（回调执行顺序）：
 * - streamId / seq 为**模块级**状态：一次渲染进程页面生命周期内全局单调递增，
 *   采样 → emit → ipcRenderer.send 全程同步 FIFO，seq 严格递增；
 * - main 端 stage-gate 只接受「同流 seq 严格更大」的消息：乱序 / 重放一律丢弃，
 *   全链 latest-wins、永不回退（RectScheduler 单飞 mailbox 同语义收敛）。
 *
 * 覆盖面：元素尺寸、位置、祖先布局、滚动、transform 动画一律被覆盖——每帧直接读
 * getBoundingClientRect，不依赖 ResizeObserver / scroll 事件枚举变化源（枚举必然漏）。
 */

import type { StageRect, StageRectReport } from '../../../shared/ipc'

/** 目标元素的最小结构面（DOM Element 结构兼容）。 */
export interface StageSource {
  isConnected: boolean
  getBoundingClientRect(): { x: number; y: number; width: number; height: number }
}

export interface ElementFollowerOptions {
  /** 每帧取当前目标元素（null = 暂无目标，跳过采样继续下一帧） */
  target: () => StageSource | null
  /** 上报出口（壳内唯一调用点为 window.shell.setStageRect） */
  emit: (report: StageRectReport) => void
  /** 帧调度（必注入：DOM 环境传 window.requestAnimationFrame，测试传假实现） */
  raf: (cb: () => void) => number
  /** 帧调度取消（必注入，与 raf 配对） */
  cancelRaf: (handle: number) => void
}

export interface ElementFollower {
  /** 停止采样（幂等）；生命周期由调用方管理（Vue 侧随组件卸载自动调用） */
  stop(): void
}

/** 一次渲染进程页面生命周期内恒定的流标识（模块级 = 进程内全局唯一）。 */
const STREAM_ID = `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
let seqCounter = 0

/** 亚像素抖动合并阈值（CSS px）：小于它的位移不上报。 */
const EPSILON = 0.01

function rectChanged(prev: StageRect | null, next: StageRect): boolean {
  if (prev === null) return true
  return (
    Math.abs(prev.x - next.x) > EPSILON ||
    Math.abs(prev.y - next.y) > EPSILON ||
    Math.abs(prev.width - next.width) > EPSILON ||
    Math.abs(prev.height - next.height) > EPSILON
  )
}

export function createElementFollower(options: ElementFollowerOptions): ElementFollower {
  let handle: number | null = null
  let stopped = false
  let last: StageRect | null = null

  const tick = (): void => {
    handle = null
    if (stopped) return
    const el = options.target()
    if (el !== null && el.isConnected) {
      const box = el.getBoundingClientRect()
      const rect: StageRect = { x: box.x, y: box.y, width: box.width, height: box.height }
      if (rectChanged(last, rect)) {
        last = rect
        seqCounter += 1
        options.emit({ streamId: STREAM_ID, seq: seqCounter, rect })
      }
    }
    handle = options.raf(tick)
  }

  handle = options.raf(tick)

  return {
    stop(): void {
      stopped = true
      if (handle !== null) {
        options.cancelRaf(handle)
        handle = null
      }
    }
  }
}
