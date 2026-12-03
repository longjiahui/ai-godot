/**
 * 有界子进程执行（通用件）：超时按显式 PID（Windows 连带子进程树）终止（R6）、
 * stdout/stderr 过程中有界尾部缓冲（资源上限在处理过程中生效）、kill 后宽限期收敛。
 * 调用方以 label 区分错误文案（Godot / sand3d runner 等）。
 */

import { spawn as nodeSpawn } from 'node:child_process'
import { ErrorCode, GatewayError } from '../errors'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  durationMs: number
}

/**
 * 有界尾部缓冲：超限即丢头部、保留尾部，不做全量累计。
 * 保留字节上限 maxBytes；解码后文本长度 ≤ maxBytes（UTF-8 每字符 ≥1 字节）。
 */
export class TailBuffer {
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

/**
 * Windows：taskkill /T 连带终止显式 PID 起始的子进程树（不留孤儿）；仍以显式 PID
 * 为起点，不按镜像名扫杀（R6）。其他平台无树语义，不处理。
 */
export function killProcessTree(pid: number): void {
  if (process.platform !== 'win32') return
  try {
    nodeSpawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => {
        // taskkill 不可用或进程已退出：忽略
      }
    )
  } catch {
    // 进程已自行退出：忽略
  }
}

const MAX_CAPTURE = 64 * 1024
const KILL_GRACE_MS = 5_000

/**
 * 有界运行一个外部命令。stdout/stderr 与退出并发读取、各自保留尾部 MAX_CAPTURE；
 * 超时按显式 PID（+子进程树）终止后抛 E_TIMEOUT，kill 后宽限期满仍不退出也照常收敛。
 */
export async function runBounded(
  exe: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; label?: string } = {}
): Promise<RunResult> {
  const started = Date.now()
  const proc = Bun.spawn([exe, ...args], {
    cwd: opts.cwd,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore'
  })

  let timedOut = false
  const exitedP = proc.exited
  const timeoutMs = opts.timeoutMs
  const cancelTimers: (() => void)[] = []
  if (timeoutMs !== undefined) {
    const killTimer = setTimeout(() => {
      timedOut = true
      // R6：只杀本次 spawn 的显式 PID（+其子进程树）
      try {
        proc.kill()
      } catch {
        // 进程已自行退出：忽略
      }
      if (proc.pid > 0) killProcessTree(proc.pid)
    }, timeoutMs)
    cancelTimers.push(() => clearTimeout(killTimer))
  }

  const stdout = new TailBuffer(MAX_CAPTURE)
  const stderr = new TailBuffer(MAX_CAPTURE)
  const pump = (stream: ReadableStream<Uint8Array> | null, sink: TailBuffer): Promise<void> =>
    stream === null
      ? Promise.resolve()
      : stream.pipeTo(new WritableStream<Uint8Array>({ write: (chunk) => sink.append(chunk) })).catch(() => {})
  const pumpP = Promise.all([
    pump(proc.stdout as ReadableStream<Uint8Array> | null, stdout),
    pump(proc.stderr as ReadableStream<Uint8Array> | null, stderr)
  ])

  // kill 失败兜底：超时 + 宽限期满仍不退出也收敛（不留永久悬挂）
  const raceWithGrace =
    timeoutMs !== undefined
      ? Promise.race([
          exitedP,
          new Promise<null>((resolve) => {
            const graceTimer = setTimeout(resolve, timeoutMs + KILL_GRACE_MS)
            cancelTimers.push(() => clearTimeout(graceTimer))
          })
        ])
      : null
  const code = raceWithGrace !== null ? await raceWithGrace : await exitedP
  for (const cancel of cancelTimers) cancel()

  if (timedOut || code === null) {
    throw new GatewayError(
      ErrorCode.Timeout,
      `${opts.label ?? '进程'} 执行超时（${String(timeoutMs)}ms）: ${args.join(' ')}`,
      {
        pid: proc.pid,
        stdoutTail: stdout.text().slice(-2000),
        stderrTail: stderr.text().slice(-2000)
      }
    )
  }

  // 进程已正常退出：管道随即关闭，等待读腿排干（理论上瞬时完成）
  await pumpP

  return { code, stdout: stdout.text(), stderr: stderr.text(), durationMs: Date.now() - started }
}
