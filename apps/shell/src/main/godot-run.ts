/**
 * Godot 二进制受限执行（自 gateway godot/bin.ts 迁移适配 Node）：
 * manager 页创建/登记链路直接 spawn godot（不经 gateway sidecar——配套未启动）。
 * R6：只按显式 PID 终止（Windows 连带子进程树）；超时必杀并抛 E_TIMEOUT，不永久悬挂。
 */

import { spawn as nodeSpawn } from 'node:child_process'
import { ServiceError } from './errors'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  durationMs: number
}

/**
 * 有界尾部缓冲：资源上限在处理过程中生效（超限即丢头部、保留尾部），不做全量累计。
 */
class TailBuffer {
  private chunks: Buffer[] = []
  private bytes = 0

  constructor(private readonly maxBytes: number) {}

  append(chunk: Uint8Array): void {
    const b = Buffer.from(chunk)
    this.chunks.push(b)
    this.bytes += b.byteLength
    while (this.bytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift()
      if (dropped !== undefined) this.bytes -= dropped.byteLength
    }
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf-8')
  }
}

/** Windows：taskkill /T 连带终止显式 PID 起始的子进程树（R6）。 */
export function killProcessTree(pid: number): void {
  if (process.platform !== 'win32') return
  try {
    nodeSpawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {
      // taskkill 不可用或进程已退出：忽略
    })
  } catch {
    // 进程已自行退出：忽略
  }
}

const MAX_CAPTURE = 64 * 1024
const KILL_GRACE_MS = 5_000
export const GODOT_RUN_TIMEOUT_IMPORT_MS = 180_000
export const GODOT_RUN_TIMEOUT_SMOKE_MS = 60_000

/**
 * 有界运行一个 Godot 命令（manager 页创建链：import / boot 冒烟）。
 * stdout/stderr 并发读取、各自保留尾部 MAX_CAPTURE；超时按显式 PID（+子进程树）
 * 终止后抛 E_TIMEOUT，kill 后宽限期满仍不退出也照常收敛。
 */
export async function runGodot(
  godotExe: string,
  args: string[],
  opts: { timeoutMs: number }
): Promise<RunResult> {
  const started = Date.now()
  const proc = nodeSpawn(godotExe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: false
  })

  let timedOut = false
  /** spawn 失败持有器（属性访问避免 TS 对闭包赋值的收窄误判）。 */
  const spawnFailure: { error: Error | null } = { error: null }
  const cancelTimers: (() => void)[] = []
  const killTimer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill()
    } catch {
      // 进程已自行退出：忽略
    }
    const pid = proc.pid
    if (pid !== undefined) killProcessTree(pid)
  }, opts.timeoutMs)
  cancelTimers.push(() => clearTimeout(killTimer))
  // spawn 失败（ENOENT 等）只发 error 不发 exit：立即收敛为失败（不等到超时）
  proc.on('error', (e) => {
    spawnFailure.error = e
  })

  const stdout = new TailBuffer(MAX_CAPTURE)
  const stderr = new TailBuffer(MAX_CAPTURE)
  const pump = (stream: NodeJS.ReadableStream | null, sink: TailBuffer): Promise<void> =>
    stream === null
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          stream.on('data', (chunk: Buffer) => sink.append(chunk))
          stream.on('end', () => resolve())
          stream.on('error', () => resolve())
        })
  const pumpP = Promise.all([pump(proc.stdout, stdout), pump(proc.stderr, stderr)])

  const code = await new Promise<number | null>((resolve) => {
    const done = (c: number | null): void => resolve(c)
    proc.once('exit', done)
    proc.once('error', () => done(null))
    const grace = setTimeout(() => resolve(null), opts.timeoutMs + KILL_GRACE_MS)
    cancelTimers.push(() => clearTimeout(grace))
  })
  for (const cancel of cancelTimers) cancel()
  await pumpP

  if (spawnFailure.error !== null) {
    throw new ServiceError('E_GODOT_MISSING', `Godot spawn 失败: ${String(spawnFailure.error.message)}（${godotExe}）`)
  }

  if (timedOut || code === null) {
    throw new ServiceError('E_TIMEOUT', `Godot 执行超时（${String(opts.timeoutMs)}ms）: ${args.join(' ')}`)
  }

  return { code, stdout: stdout.text(), stderr: stderr.text(), durationMs: Date.now() - started }
}
