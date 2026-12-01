/**
 * GatewayManager：gateway sidecar 生命周期管理（主进程只管生命周期，不承载 gateway 业务——PLAN 组件职责）。
 *
 * 复用优先：本机已有 gateway 实例（/health 活）时直接复用（外部 agent 的 MCP 实例与壳共享，
 * 审计同一库）；未运行才 spawn Bun sidecar。端口 = 插件发现端口（必须与插件 EditorSetting 一致，
 * 硬约束保证单实例）。凭证：壳优先透传 ANFOGAME_GATEWAY_TOKEN（与外部工作流共享同一 token），
 * 未配置时 spawn 路径生成随机 token（仅本壳与子进程共享）；复用路径要求 env 显式配置，否则 fail-fast。
 * 壳退出只终止自己 spawn 的子进程（R6 显式 PID）。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import { GatewayClient } from './client'

const HEALTH_POLL_MS = 300
const SIDECAR_READY_TIMEOUT_MS = 20_000
const HEALTH_TIMEOUT_MS = 2_000
const MAX_LOG_LINE = 500

/** gateway HTTP 端口：与 gateway config.ts 读同一 env、同一缺省（env 契约，两侧同步改动）。 */
export function resolveHttpPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['ANFOGAME_GODOTAI_HTTP_PORT'] || ''
  if (raw === '') return 8000
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    throw new ServiceError('E_GATEWAY_CONFIG', `ANFOGAME_GODOTAI_HTTP_PORT 必须是 1-65535 的整数，得到: ${raw}`)
  }
  return n
}

/**
 * 解析 bun 可执行文件：显式 env → PATH 逐目录扫描 → 已知安装位置（fnm 全局 / 官方 ~/.bun）。
 * GUI 启动的壳 PATH 可能缺 fnm multishell 目录，不能只依赖 spawn 'bun'。
 */
export function resolveBunExe(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['ANFOGAME_BUN'] || ''
  if (explicit !== '') {
    if (existsSync(explicit)) return explicit
    throw new ServiceError('E_GATEWAY_BUN_MISSING', `ANFOGAME_BUN 指定的路径不存在: ${explicit}`)
  }
  const pathDirs = (env['PATH'] || '').split(';').map((s) => s.trim()).filter(Boolean)
  for (const dir of pathDirs) {
    const candidate = path.join(dir, 'bun.exe')
    if (existsSync(candidate)) return candidate
  }
  const home = env['USERPROFILE'] || ''
  const roaming = env['APPDATA'] || (home === '' ? '' : path.join(home, 'AppData', 'Roaming'))
  const candidates: string[] = []
  if (home !== '') candidates.push(path.join(home, '.bun', 'bin', 'bun.exe'))
  if (roaming !== '') {
    const fnmRoot = path.join(roaming, 'fnm', 'node-versions')
    if (existsSync(fnmRoot)) {
      for (const v of readdirSync(fnmRoot)) {
        candidates.push(path.join(fnmRoot, v, 'installation', 'node_modules', 'bun', 'bin', 'bun.exe'))
      }
    }
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new ServiceError(
    'E_GATEWAY_BUN_MISSING',
    '未找到 bun 可执行文件（gateway 以 Bun 运行）：安装 bun（npm i -g bun）或用 ANFOGAME_BUN 显式指定路径'
  )
}

/** 健康探测：/health 200 即存活（无鉴权端点，专为探活设计）。 */
export async function healthOk(baseUrl: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    return res.status === 200
  } catch {
    return false
  }
}

function pipeLog(stream: NodeJS.ReadableStream, kind: 'stdout' | 'stderr', tail: { value: string }): void {
  stream.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8').trim()
    if (text === '') return
    const clipped = text.length > MAX_LOG_LINE ? `${text.slice(0, MAX_LOG_LINE)}…` : text
    tail.value = `${tail.value}\n${clipped}`.slice(-MAX_LOG_LINE * 2)
    if (kind === 'stdout') logger.info(`[gateway] ${clipped}`)
    else logger.warn(`[gateway] ${clipped}`)
  })
}

export class GatewayManager {
  private child: ChildProcess | null = null
  private clientPromise: Promise<GatewayClient> | null = null
  private disposed = false

  constructor(private readonly appRoot: string) {}

  /** 幂等 ensure：健康探测 → 复用或 spawn。失败后允许重试（清空 memo）。 */
  ensure(): Promise<GatewayClient> {
    if (this.clientPromise === null) {
      this.clientPromise = this.ensureOnce().catch((e) => {
        this.clientPromise = null
        throw e
      })
    }
    return this.clientPromise
  }

  /** 壳退出：只终止自己 spawn 的子进程（复用实例归它的启动者管）。 */
  dispose(): void {
    this.disposed = true
    this.clientPromise = null
    const child = this.child
    this.child = null
    if (child !== null && child.exitCode === null && child.signalCode === null) {
      child.kill()
      logger.info('gateway sidecar terminated', { pid: child.pid })
    }
  }

  private async ensureOnce(): Promise<GatewayClient> {
    const port = resolveHttpPort()
    const baseUrl = `http://127.0.0.1:${String(port)}`
    if (await healthOk(baseUrl)) {
      const token = process.env['ANFOGAME_GATEWAY_TOKEN'] || ''
      if (token === '') {
        throw new ServiceError(
          'E_GATEWAY_TOKEN_REQUIRED',
          `检测到已有 gateway 实例（${baseUrl}），但壳未配置 ANFOGAME_GATEWAY_TOKEN，无法复用；` +
            '设置该 env（与实例一致）后重启壳，或结束已有 gateway 进程'
        )
      }
      logger.info('gateway: 复用已有实例', { baseUrl })
      return new GatewayClient({ baseUrl, token })
    }
    return this.spawnSidecar(port, baseUrl)
  }

  private spawnSidecar(port: number, baseUrl: string): GatewayClient | Promise<GatewayClient> {
    if (this.disposed) throw new ServiceError('E_GATEWAY_UNAVAILABLE', '壳正在退出，不再启动 gateway sidecar')
    const bunExe = resolveBunExe()
    const entry = path.resolve(this.appRoot, '..', '..', 'apps', 'gateway', 'src', 'index.ts')
    if (!existsSync(entry)) {
      throw new ServiceError('E_GATEWAY_ENTRY_MISSING', `gateway 入口不存在: ${entry}（打包形态的 sidecar 落地前，M3 仅支持仓库内运行）`)
    }
    const token = process.env['ANFOGAME_GATEWAY_TOKEN'] || randomBytes(32).toString('hex')
    logger.info('gateway: 启动 sidecar', { bunExe, entry, port })
    const child = spawn(bunExe, [entry], {
      env: { ...process.env, ANFOGAME_GATEWAY_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: false
    })
    const pid = child.pid
    if (pid === undefined) throw new ServiceError('E_GATEWAY_SPAWN_FAILED', 'gateway sidecar spawn 未返回 pid')
    this.child = child
    const tail = { value: '' }
    if (child.stdout !== null) pipeLog(child.stdout, 'stdout', tail)
    if (child.stderr !== null) pipeLog(child.stderr, 'stderr', tail)

    let exited: { code: number | null } | null = null
    child.on('exit', (code) => {
      exited = { code }
      logger.error('gateway sidecar exited', { pid, code, stderrTail: tail.value })
    })

    return this.waitReady(baseUrl, token, pid, () => exited, tail)
  }

  private async waitReady(
    baseUrl: string,
    token: string,
    pid: number,
    exited: () => { code: number | null } | null,
    tail: { value: string }
  ): Promise<GatewayClient> {
    const deadline = Date.now() + SIDECAR_READY_TIMEOUT_MS
    for (;;) {
      if (this.disposed) throw new ServiceError('E_GATEWAY_UNAVAILABLE', '壳退出中，放弃等待 gateway 就绪')
      if (exited() !== null) {
        throw new ServiceError(
          'E_GATEWAY_SPAWN_FAILED',
          `gateway sidecar 启动即退出（pid=${String(pid)}，端口被占或配置错误）。stderr 尾迹:${tail.value}`
        )
      }
      if (await healthOk(baseUrl)) {
        logger.info('gateway sidecar ready', { pid, baseUrl })
        return new GatewayClient({ baseUrl, token })
      }
      if (Date.now() >= deadline) {
        throw new ServiceError(
          'E_GATEWAY_UNAVAILABLE',
          `gateway sidecar 就绪超时（${String(SIDECAR_READY_TIMEOUT_MS)}ms，pid=${String(pid)}）。stderr 尾迹:${tail.value}`
        )
      }
      await new Promise<void>((resolve) => setTimeout(resolve, HEALTH_POLL_MS))
    }
  }
}
