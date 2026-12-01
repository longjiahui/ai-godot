import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RectScheduler, type RectWorkerLike, type WorkerMessage } from '../src/main/win32/rect-scheduler'

/** 调度器对 worker 依赖面的假实现：记录派发任务，可手动注入 ack / error / exit。 */
class FakeWorker implements RectWorkerLike {
  readonly sent: Array<{ id: number; hwnd: number }> = []
  terminated = false
  private readonly onMessage: Array<(msg: WorkerMessage) => void> = []
  private readonly onError: Array<(e: Error) => void> = []
  private readonly onExit: Array<() => void> = []

  postMessage(job: { id: number; hwnd: number }): void {
    this.sent.push({ id: job.id, hwnd: job.hwnd })
  }

  on(event: 'message', cb: (msg: WorkerMessage) => void): unknown
  on(event: 'error', cb: (e: Error) => void): unknown
  on(event: 'exit', cb: () => void): unknown
  on(event: 'message' | 'error' | 'exit', cb: unknown): unknown {
    if (event === 'message') this.onMessage.push(cb as (msg: WorkerMessage) => void)
    else if (event === 'error') this.onError.push(cb as (e: Error) => void)
    else this.onExit.push(cb as () => void)
    return this
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }

  ack(id: number, ok = true): void {
    for (const cb of this.onMessage) cb({ id, ok })
  }

  crash(e: Error): void {
    for (const cb of this.onError) cb(e)
  }
}

interface PlaceArgs {
  hwnd?: number
  x?: number
  y?: number
  width?: number
  height?: number
  flags?: number
}

function makeScheduler(opts: { factory?: (path: string) => RectWorkerLike; onRecovered?: () => void } = {}): {
  scheduler: RectScheduler
  workers: FakeWorker[]
  recovered: () => number
} {
  const workers: FakeWorker[] = []
  let recoverCount = 0
  const factory = opts.factory ?? (() => {
    const w = new FakeWorker()
    workers.push(w)
    return w
  })
  const scheduler = new RectScheduler('/fake/main', {
    onRecovered: () => {
      recoverCount += 1
    },
    workerFactory: factory
  })
  return { scheduler, workers, recovered: () => recoverCount }
}

function place(scheduler: RectScheduler, args: PlaceArgs = {}): void {
  scheduler.place(args.hwnd ?? 1001, args.x ?? 10, args.y ?? 20, args.width ?? 640, args.height ?? 360, args.flags ?? 20)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('RectScheduler 单飞 mailbox（latest-wins）', () => {
  it('in-flight 期间 place 只覆盖 inbox，ack 后派发最新一个', () => {
    const { scheduler, workers } = makeScheduler()
    place(scheduler, { x: 1 })
    expect(workers[0]!.sent).toEqual([{ id: 1, hwnd: 1001 }])
    place(scheduler, { x: 2 }) // 被下一条覆盖
    place(scheduler, { x: 3 })
    expect(workers[0]!.sent).toHaveLength(1) // 单飞：不排队
    workers[0]!.ack(1)
    expect(workers[0]!.sent).toHaveLength(2)
    expect(workers[0]!.sent[1]!).toEqual({ id: 3, hwnd: 1001 }) // 只有最新任务存活
  })

  it('in-flight 卡死超过 stale 窗口后重建 worker，并把 inbox 最新任务派发给新 worker', () => {
    const { scheduler, workers, recovered } = makeScheduler()
    place(scheduler, { x: 1 }) // worker#1，卡死不 ack
    vi.setSystemTime(6_000) // > WORKER_STALE_MS(5s)
    place(scheduler, { x: 2 })
    expect(workers[0]!.terminated).toBe(true)
    expect(workers).toHaveLength(2)
    expect(workers[1]!.sent).toEqual([{ id: 2, hwnd: 1001 }])
    workers[1]!.ack(2)
    expect(recovered()).toBe(1) // 重建后首次成功 ack → 恢复刷新恰一次
    workers[1]!.ack(2)
    expect(recovered()).toBe(1)
  })

  it('孤儿 worker 的迟到 ack 按 id 丢弃，不污染新一代任务状态', () => {
    const { scheduler, workers, recovered } = makeScheduler()
    place(scheduler, { x: 1 }) // worker#1 in-flight id=1
    vi.setSystemTime(6_000)
    place(scheduler, { x: 2 }) // 重建 → worker#2 in-flight id=2
    workers[0]!.ack(1) // 孤儿迟到 ack
    expect(recovered()).toBe(0)
    workers[1]!.ack(2)
    expect(recovered()).toBe(1)
  })

  it('重建与最新任务派发在同一 place 内完成，恢复刷新恰一次', () => {
    const { scheduler, workers, recovered } = makeScheduler()
    place(scheduler, { x: 1 })
    vi.setSystemTime(6_000)
    place(scheduler, { x: 2 }) // 重建 → worker#2 立即派发 id=2
    expect(workers[1]!.sent).toEqual([{ id: 2, hwnd: 1001 }])
    workers[1]!.ack(2)
    expect(recovered()).toBe(1)
  })
})

describe('RectScheduler worker 故障重建', () => {
  it('worker error 后重建：作废 in-flight、旧任务不补发，只派发后续新任务', () => {
    const { scheduler, workers, recovered } = makeScheduler()
    place(scheduler, { x: 1 })
    workers[0]!.crash(new Error('boom'))
    expect(workers[0]!.terminated).toBe(true)
    place(scheduler, { x: 2 }) // 新 worker 只收到 id=2（id=1 已随 in-flight 作废）
    expect(workers[1]!.sent).toEqual([{ id: 2, hwnd: 1001 }])
    workers[1]!.ack(2)
    expect(recovered()).toBe(1) // 故障重建同样享受恢复刷新
  })

  it('spawn 失败时 inbox 保留，后续 place 重试成功后派发', () => {
    let calls = 0
    const workers: FakeWorker[] = []
    const { scheduler } = makeScheduler({
      factory: () => {
        calls += 1
        if (calls === 1) throw new Error('spawn failed')
        const w = new FakeWorker()
        workers.push(w)
        return w
      }
    })
    place(scheduler, { x: 1 }) // spawn 失败，无崩溃
    place(scheduler, { x: 2 }) // spawn 成功，派发 inbox 最新
    expect(workers[0]!.sent).toEqual([{ id: 2, hwnd: 1001 }])
  })

  it('dispose 终止 worker 并清空状态', async () => {
    const { scheduler, workers } = makeScheduler()
    place(scheduler)
    scheduler.dispose()
    expect(workers[0]!.terminated).toBe(true)
  })
})
