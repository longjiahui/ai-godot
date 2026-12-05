/**
 * GatewayManager：gateway sidecar 生命周期管理（主进程只管生命周期，不承载 gateway 业务——PLAN 组件职责）。
 *
 * 项目配套语义：**每个 workspace 实例 spawn 自己的 gateway**（端口由壳按实例分配，
 * DB 指向 <项目>/.anfogame/gateway.db，boot env 绑定项目）——「复用已有实例」分支随
 * 多项目并行移除（端口隔离后不存在共享实例）。凭证：透传 ANFOGAME_GATEWAY_TOKEN 优先，
 * 未配置时生成随机 token（仅本壳与子进程共享）。MCP 面鉴权模式按实例注入
 * （ANFOGAME_GATEWAY_MCP_AUTH = 解析后的最终值，覆盖同名用户 env）。
 * 壳退出只终止自己 spawn 的子进程（R6 显式 PID）。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import { GatewayClient } from './client'
import { MCP_AUTH_ENV } from '../mcp-auth'
import type { McpAuthMode } from '../../shared/ipc'

const HEALTH_POLL_MS = 300
const SIDECAR_READY_TIMEOUT_MS = 20_000
const HEALTH_TIMEOUT_MS = 2_000
const MAX_LOG_LINE = 500

export interface GatewayProjectOptions {
  /** 仓库根（appRoot） */
  appRoot: string
  /** 项目配套 DB：<项目>/.anfogame/gateway.db */
  dbPath: string
  /** 本实例分配的 HTTP/WS 端口（多项目并行隔离） */
  httpPort: number
  wsPort: number
  /** boot 绑定项目（gateway 单项目实例） */
  projectId: string
  projectPath: string
  /** MCP 面鉴权模式（解析后的最终值；注入 sidecar env —— spawn 期定档，改设置下次启动生效） */
  mcpAuth: McpAuthMode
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
    logGatewayLine(clipped, kind === 'stderr' ? 'warn' : 'info')
  })
}

/**
 * gateway 日志行分流：gateway logger 输出 JSON lines（含 level 字段），且全部走 stderr
 * （其硬约束：stdout 是 MCP stdio 协议通道）。stderr ≠ warn——按 level 字段还原真实级别；
 * 非 JSON 行（bun 运行时原始 stderr 输出）按来源流回落，不静默吞。
 */
function logGatewayLine(text: string, fallback: 'info' | 'warn'): void {
  try {
    const level = (JSON.parse(text) as { level?: unknown })['level']
    if (level === 'error') return logger.error(`[gateway] ${text}`)
    if (level === 'warn') return logger.warn(`[gateway] ${text}`)
    if (level === 'info' || level === 'debug') return logger.info(`[gateway] ${text}`)
  } catch {
    // 非 JSON：回落到按流分级
  }
  if (fallback === 'warn') logger.warn(`[gateway] ${text}`)
  else logger.info(`[gateway] ${text}`)
}

/** 解析 bun 可执行文件：显式 env → PATH 逐目录扫描 → 已知安装位置（fnm 全局 / 官方 ~/.bun）。
 *  GUI 启动的壳 PATH 可能缺 fnm multishell 目录，不能只依赖 spawn 'bun'。 */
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

export class GatewayManager {
  private child: ChildProcess | null = null
  private clientPromise: Promise<GatewayClient> | null = null
  private disposed = false
  /** 最近一次 spawn 使用的 token（自动重启重生后随 spawn 更新；launcher 运行信息块展示源） */
  private lastToken: string | null = null

  constructor(private readonly opts: GatewayProjectOptions) {}

  /** 运行信息投影：baseUrl 恒定（端口在构造期已分配）；token null = 尚未 spawn 过。 */
  info(): { baseUrl: string; token: string | null } {
    return { baseUrl: `http://127.0.0.1:${String(this.opts.httpPort)}`, token: this.lastToken }
  }

  /** 幂等 ensure：spawn 自己的 sidecar（端口隔离，无复用分支）。失败后允许重试（清空 memo）。 */
  ensure(): Promise<GatewayClient> {
    if (this.clientPromise === null) {
      this.clientPromise = this.ensureOnce().catch((e) => {
        this.clientPromise = null
        throw e
      })
    }
    return this.clientPromise
  }

  /** workspace 关闭：终止自己 spawn 的子进程（连带编辑器由 gateway dispose 链完成）。 */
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
    if (this.disposed) throw new ServiceError('E_GATEWAY_UNAVAILABLE', 'workspace 正在退出，不再启动 gateway sidecar')
    return await this.spawnSidecar()
  }

  private spawnSidecar(): GatewayClient | Promise<GatewayClient> {
    const bunExe = resolveBunExe()
    const entry = path.resolve(this.opts.appRoot, '..', '..', 'apps', 'gateway', 'src', 'index.ts')
    if (!existsSync(entry)) {
      throw new ServiceError('E_GATEWAY_ENTRY_MISSING', `gateway 入口不存在: ${entry}（打包形态的 sidecar 落地前，仅支持仓库内运行）`)
    }
    const baseUrl = `http://127.0.0.1:${String(this.opts.httpPort)}`
    const token = process.env['ANFOGAME_GATEWAY_TOKEN'] || randomBytes(32).toString('hex')
    this.lastToken = token
    logger.info('gateway: 启动项目配套 sidecar', {
      bunExe,
      entry,
      httpPort: this.opts.httpPort,
      wsPort: this.opts.wsPort,
      projectId: this.opts.projectId
    })
    const child = spawn(bunExe, [entry], {
      env: {
        ...process.env,
        ANFOGAME_GATEWAY_TOKEN: token,
        // 解析后的最终鉴权模式（覆盖同名的用户 env：项目级设置优先，见 main/mcp-auth.ts）
        [MCP_AUTH_ENV]: this.opts.mcpAuth,
        ANFOGAME_GATEWAY_DB: this.opts.dbPath,
        ANFOGAME_GODOTAI_HTTP_PORT: String(this.opts.httpPort),
        ANFOGAME_GODOTAI_WS_PORT: String(this.opts.wsPort),
        ANFOGAME_ACTIVE_PROJECT_ID: this.opts.projectId,
        ANFOGAME_ACTIVE_PROJECT_PATH: this.opts.projectPath
      },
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
      // 崩溃后清空 ensure memo：下次 gateway 域调用（列表/装载/工具）自动重 spawn，
      // 不留「memoized 死 client」——否则 sidecar 退出后全部 gateway 功能静默死亡且永不恢复
      if (!this.disposed && this.clientPromise !== null) {
        this.clientPromise = null
        logger.warn('gateway sidecar 将在下次调用时自动重启')
      }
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
      if (this.disposed) throw new ServiceError('E_GATEWAY_UNAVAILABLE', 'workspace 退出中，放弃等待 gateway 就绪')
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
