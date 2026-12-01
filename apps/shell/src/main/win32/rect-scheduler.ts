/**
 * RectScheduler：窗口手术调度器（FFI 在 worker 线程执行，主进程永不阻塞——挂死根治）。
 *
 * 时序模型（回调执行顺序的保证）：
 * - **单飞 mailbox（latest-wins 合并点）**：同一时刻至多一个手术在 worker 中执行、
 *   一个最新任务在 inbox 排队；in-flight 未归期间新 place 只覆盖 inbox，绝不排队堆积。
 *   因此「最终生效矩形 = 全局最新一次 place」，中间态被合并跳过（设计使然），永不回退。
 * - **单 worker 内严格 FIFO**：任务按派发顺序执行，SetWindowPos 顺序 == place 顺序。
 * - **worker 卡死超时重建**（SetWindowPos 对真挂起窗口无超时语义，孤儿线程由进程退出回收）：
 *   重建后由新 worker 继续派发 inbox 最新任务；孤儿 worker 至多卡着一个已执行中的旧手术，
 *   它完成后可能与新位置差一步——首次成功 ack 后触发 onRecovered 重放当前矩形抹平回归。
 * - 孤儿 worker 的迟到 ack 按任务 id 判别直接忽略，不影响新一代任务状态。
 *
 * worker 文件 = electron-vite main 段第二入口产物（out/main/rect-worker.js，CJS）。
 */

import { Worker } from 'node:worker_threads'
import path from 'node:path'
import { logger } from '../logger'

const WORKER_STALE_MS = 5_000

interface Job {
  id: number
  hwnd: number
  x: number
  y: number
  width: number
  height: number
  flags: number
}

interface InFlight {
  id: number
  sentAt: number
}

/** 调度器对 worker 的最小依赖面（Node Worker 结构兼容；测试可注入假实现）。 */
export interface RectWorkerLike {
  postMessage(job: Job): void
  on(event: 'message', cb: (msg: WorkerMessage) => void): unknown
  on(event: 'error', cb: (e: Error) => void): unknown
  on(event: 'exit', cb: () => void): unknown
  terminate(): Promise<number>
}

export type WorkerMessage = { id: number; ok: boolean; skipped?: boolean; reason?: string }

export interface RectSchedulerOptions {
  /** worker 重建并首次成功 ack 后回调（重放当前最新矩形，抹平孤儿残留的旧矩形回归） */
  onRecovered?: () => void
  /** worker 工厂（测试注入）；缺省 Node Worker，加载 mainDir 下 rect-worker.js */
  workerFactory?: (workerPath: string) => RectWorkerLike
}

export class RectScheduler {
  private worker: RectWorkerLike | null = null
  private readonly workerPath: string
  private nextId = 0
  /** 待派发的最新任务（latest-wins：新 place 直接覆盖，旧任务就地作废） */
  private inbox: Job | null = null
  /** 当前在 worker 中执行的任务（未 ack）；单飞——非空期间不派发新任务 */
  private inFlight: InFlight | null = null
  /** worker 重建后置位，待新 worker 首次成功 ack 时触发 onRecovered */
  private pendingRecoveryRefresh = false

  constructor(
    mainDir: string,
    private readonly opts: RectSchedulerOptions = {}
  ) {
    this.workerPath = path.join(mainDir, 'rect-worker.js')
  }

  /** 放置窗口到物理矩形（异步派发；latest-wins 合并，只关心最新一次结果）。 */
  place(hwnd: number, x: number, y: number, width: number, height: number, flags: number): void {
    this.inbox = { id: ++this.nextId, hwnd, x, y, width, height, flags }
    // 卡死探测必须在每次 place 无条件执行：in-flight 卡住时 flush 会被单飞门提前拦下，
    // 探测若藏在 flush 派发成功路径内，worker 永不重建（跟随死锁）
    this.reapStale()
    this.flush()
  }

  /** 壳退出：尝试终止 worker（native 阻塞中会失败——孤儿线程由进程退出回收）。 */
  dispose(): void {
    this.inbox = null
    this.inFlight = null
    this.terminateWorker()
  }

  /** 派发门：单飞 + inbox 非空才发送；worker 缺位时先建（失败则 inbox 保留待重试）。 */
  private flush(): void {
    if (this.inFlight !== null || this.inbox === null) return
    const worker = this.ensureWorker()
    if (worker === null) return // spawn 失败：inbox 保留，下次 place 重试
    const job = this.inbox
    this.inbox = null
    this.inFlight = { id: job.id, sentAt: Date.now() }
    worker.postMessage(job)
  }

  private onMessage(msg: WorkerMessage): void {
    // 非 in-flight id = 孤儿 worker 的迟到 ack：直接忽略（状态已归新一代任务）
    if (this.inFlight === null || msg.id !== this.inFlight.id) return
    this.inFlight = null
    if (msg.skipped === true) {
      logger.warn('rect worker skipped surgery', { reason: msg.reason })
    } else if (msg.ok !== true) {
      logger.warn('rect worker SetWindowPos failed', { reason: msg.reason })
    }
    if (this.pendingRecoveryRefresh) {
      // 重建后的首次成功 ack：孤儿残留的旧手术已尘埃落定，重放当前矩形收敛
      this.pendingRecoveryRefresh = false
      this.opts.onRecovered?.()
    }
    this.flush()
  }

  private ensureWorker(): RectWorkerLike | null {
    if (this.worker !== null) return this.worker
    const spawn = this.opts.workerFactory ?? ((p: string) => new Worker(p))
    let worker: RectWorkerLike
    try {
      worker = spawn(this.workerPath)
    } catch (e) {
      logger.error('rect worker spawn failed', { error: String(e) })
      return null
    }
    worker.on('message', (msg: WorkerMessage) => this.onMessage(msg))
    worker.on('error', (e) => {
      logger.error('rect worker crashed，重建', { error: String(e) })
      if (this.worker === worker) {
        this.rebuild()
        this.flush()
      }
    })
    worker.on('exit', () => {
      if (this.worker === worker) {
        // 未经 error 的自行退出（脚本崩在前置阶段）：同样走重建路径
        this.rebuild()
        this.flush()
      }
    })
    this.worker = worker
    return worker
  }

  /** 卡死探测：in-flight 超过 stale 窗口（SetWindowPos 对挂起窗口无超时）→ 重建 worker。 */
  private reapStale(): void {
    if (this.inFlight === null) return
    if (Date.now() - this.inFlight.sentAt <= WORKER_STALE_MS) return
    logger.warn('rect worker stale（疑似被挂起窗口阻塞），重建 worker', { jobId: this.inFlight.id })
    this.rebuild()
    this.flush()
  }

  private rebuild(): void {
    // in-flight 任务作废（孤儿线程可能仍在 native 调用中，其 ack 按 id 丢弃）
    this.inFlight = null
    this.pendingRecoveryRefresh = true
    this.terminateWorker()
  }

  private terminateWorker(): void {
    const worker = this.worker
    this.worker = null
    if (worker === null) return
    try {
      void worker.terminate().catch(() => {
        /* native 阻塞中无法强杀，忽略 */
      })
    } catch {
      /* 已退出 worker 的 terminate 同步抛错：忽略 */
    }
  }
}
