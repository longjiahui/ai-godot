/**
 * Godot 二进制解析与受限进程执行。
 * R6：只按 spawn 返回的显式 PID 终止；超时必杀并抛 E_TIMEOUT，不留孤儿。
 */

import { existsSync } from 'node:fs'
import { ErrorCode, GatewayError } from '../errors'
import type { GatewayConfig } from '../config'

export function resolveGodotExe(cfg: GatewayConfig): string {
  if (!existsSync(cfg.godotExe)) {
    throw new GatewayError(
      ErrorCode.GodotMissing,
      `Godot 可执行文件不存在: ${cfg.godotExe}（可用 ANFOGAME_GODOT_EXE 覆盖；参见 README「环境要求」）`
    )
  }
  return cfg.godotExe
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  durationMs: number
}

const MAX_CAPTURE = 64 * 1024

function cap(text: string): string {
  return text.length > MAX_CAPTURE ? text.slice(0, MAX_CAPTURE) + `…（截断，共 ${text.length} 字符）` : text
}

/**
 * 有界运行一个 Godot 命令（import / 测试 / boot 冒烟）。
 * stdout/stderr 捕获上限 MAX_CAPTURE；超时按显式 PID kill 后抛 E_TIMEOUT。
 */
export async function runGodot(
  godotExe: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {}
): Promise<RunResult> {
  const started = Date.now()
  const proc = Bun.spawn([godotExe, ...args], {
    cwd: opts.cwd,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore'
  })

  let timedOut = false
  const timer = opts.timeoutMs
  ? setTimeout(() => {
      // R6：只杀本次 spawn 的显式 PID
      timedOut = true
      try {
        proc.kill()
      } catch {
        // 进程已自行退出：忽略
      }
    }, opts.timeoutMs)
    : null

  const exitCode = await proc.exited
  if (timer) clearTimeout(timer)
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text()
  ])

  if (timedOut) {
    throw new GatewayError(ErrorCode.Timeout, `Godot 执行超时（${String(opts.timeoutMs)}ms）: ${args.join(' ')}`, {
      pid: proc.pid,
      stdoutTail: stdout.slice(-2000),
      stderrTail: stderr.slice(-2000)
    })
  }

  return { code: exitCode, stdout: cap(stdout), stderr: cap(stderr), durationMs: Date.now() - started }
}
