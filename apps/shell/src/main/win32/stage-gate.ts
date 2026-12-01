/**
 * StageRectGate：跟随矩形上报流的传输端时序门（main 侧 IPC 边界单点）。
 *
 * 职责：按 (streamId, seq) 丢弃乱序 / 重放消息——同一流只接受 seq 严格更大的上报，
 * 与 renderer 侧 stage-follow 的单调 seq、RectScheduler 的单飞 latest-wins 共同构成
 * 「全链 latest-wins、永不回退」的时序保证（DESIGN §4）。
 *
 * 流表容量上限：渲染进程重载换新 streamId，超限时驱逐 seq 最小的旧流（最久未活跃），
 * 表不会无界增长。
 */

import { isStageRectReport, type StageRect } from '../../shared/ipc'

export interface StageRectGate {
  /** 合法且时序更新返回 rect；非法形状 / 乱序 / 重放返回 null（调用方记 warn 后丢弃） */
  accept(payload: unknown): StageRect | null
}

export function createStageRectGate(maxStreams = 8): StageRectGate {
  const lastSeq = new Map<string, number>()
  return {
    accept(payload: unknown): StageRect | null {
      if (!isStageRectReport(payload)) return null
      const seen = lastSeq.get(payload.streamId)
      if (seen !== undefined && payload.seq <= seen) return null // 乱序 / 重放：丢弃
      lastSeq.set(payload.streamId, payload.seq)
      if (lastSeq.size > maxStreams) {
        let oldestId = ''
        let oldestSeq = Number.POSITIVE_INFINITY
        for (const [id, seq] of lastSeq) {
          if (seq < oldestSeq) {
            oldestId = id
            oldestSeq = seq
          }
        }
        lastSeq.delete(oldestId)
      }
      return payload.rect
    }
  }
}
