/**
 * RectScheduler：窗口手术调度器（worker 线程执行 FFI，主进程永不阻塞——挂死根治）。
 *
 * - fire-and-forget，latest-wins：矩形放置幂等，只关心最新一次结果；
 * - worker 卡死（SetWindowPos 对挂起窗口仍可能阻塞 worker）时超时重建：
 *   主进程不受影响，旧 worker 线程孤儿化（native 调用不可 terminate 强杀，进程退出兜底回收）；
 * - worker 文件 = electron-vite main 段第二入口产物（out/main/rect-worker.js，CJS）。
 */

import { Worker, type Worker as WorkerType } from 'node:worker_threads'
import path from 'node:path'
import { logger } from '../logger'

const WORKER_STALE_MS = 5_000

interface Pending {
  id: number
  sentAt: number
}

export class RectScheduler {
  private worker: WorkerType | null = null
  private nextId = 0
  private pending = new Map<number, Pending>()
  private lastAckAt = Date.now()

  constructor(private readonly mainDir: string) {}

  /** 放置窗口到物理矩形（异步派发，不等待结果；调度器故障时告警但不阻塞调用方）。 */
  place(hwnd: number, x: number, y: number, width: number, height: number, flags: number): void {
    const worker = this.ensureWorker()
    if (worker === null) {
      logger.warn('rect scheduler unavailable，跳过本次窗口手术')
      return
    }
    const id = ++this.nextId
    this.pending.set(id, { id, sentAt: Date.now() })
    worker.postMessage({ id, hwnd, x, y, width, height, flags })
    this.reapStale()
  }

  /** 壳退出：尝试终止 worker（native 阻塞中会失败——孤儿线程由进程退出回收）。 */
  dispose(): void {
    const worker = this.worker
    this.worker = null
    this.pending.clear()
    if (worker !== null) {
      try {
        worker.terminate()
      } catch {
        /* native 阻塞中无法强杀，忽略 */
      }
    }
  }

  private ensureWorker(): WorkerType | null {
    if (this.worker !== null) return this.worker
    try {
      const worker = new Worker(path.join(this.mainDir, 'rect-worker.js'))
      worker.on('message', (msg: { id: number; ok: boolean; skipped?: boolean; reason?: string }) => {
        this.lastAckAt = Date.now()
        const sent = this.pending.get(msg.id)
        if (sent !== undefined) this.pending.delete(msg.id)
        if (msg.skipped === true) {
          logger.warn('rect worker skipped surgery', { hwndPending: this.pending.size, reason: msg.reason })
        } else if (msg.ok !== true) {
          logger.warn('rect worker SetWindowPos failed', { reason: msg.reason })
        }
      })
      worker.on('error', (e) => {
        logger.error('rect worker crashed，重建', { error: String(e) })
        this.worker = null
      })
      worker.on('exit', () => {
        if (this.worker === worker) this.worker = null
      })
      this.worker = worker
      this.lastAckAt = Date.now()
      return worker
    } catch (e) {
      logger.error('rect worker spawn failed', { error: String(e) })
      this.worker = null
      return null
    }
  }

  /** 卡死探测：有未确认任务且超过 stale 窗口 → 重建 worker（旧实例孤儿化）。 */
  private reapStale(): void {
    if (this.pending.size === 0) return
    const oldest = Math.min(...[...this.pending.values()].map((p) => p.sentAt))
    const worker = this.worker
    if (worker !== null && Date.now() - Math.max(oldest, this.lastAckAt) > WORKER_STALE_MS) {
      logger.warn('rect worker stale（疑似被挂起窗口阻塞），重建 worker', { pending: this.pending.size })
      this.pending.clear()
      this.worker = null
      try {
        worker.terminate()
      } catch {
        /* native 阻塞中无法强杀，忽略 */
      }
    }
  }
}
