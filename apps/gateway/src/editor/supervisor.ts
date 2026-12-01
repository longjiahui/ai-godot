/**
 * headless 编辑器看护：`godot --headless --editor --path <project>`（唯一 opt-in
 * env `GODOT_AI_ALLOW_HEADLESS=1`，protocol.md §4）由 gateway 常驻看护为不可见后端。
 *
 * 失联即 E_EDITOR_DOWN fail-fast（PLAN 组件职责）；崩溃有界重启（5 分钟内 3 次）；
 * 换项目先停旧实例；只按显式 PID 终止（R6）。
 */

import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import { capabilityDir, generateCapability, writeCapabilityRecord, type CapabilityRecord } from '../godotai/capability'
import { GodotAIEndpoint, type SessionSnapshot } from '../godotai/session'
import { ErrorCode, GatewayError } from '../errors'
import { logger } from '../logger'
import type { GatewayDb } from '../db/client'
import { touchProject, type ProjectRow } from '../db/repos'

const READY_TIMEOUT_MS = 60_000
const READINESS_POLL_MS = 1_000
const READINESS_SETTLE_TIMEOUT_MS = 120_000
const RESTART_WINDOW_MS = 5 * 60_000
const RESTART_MAX = 3

const OUT_TAIL_CAP = 8000

export interface SupervisorStatus {
  running: boolean
  projectId: string | null
  projectPath: string | null
  pid: number | null
  session: SessionSnapshot
}

export class EditorSupervisor {
  private proc: ChildProcess | null = null
  private project: ProjectRow | null = null
  private stopping = false
  private restartTimestamps: number[] = []
  private capability: CapabilityRecord | null = null
  private endpoint: GodotAIEndpoint | null = null

  constructor(
    private readonly cfg: GatewayConfig,
    private readonly db: GatewayDb
  ) {}

  /** 供 HTTP /godot-ai/status 路由使用（未启动时返回 null）。 */
  getEndpoint(): GodotAIEndpoint | null {
    return this.endpoint
  }

  status(): SupervisorStatus {
    return {
      running: this.proc !== null && this.proc.exitCode === null,
      projectId: this.project?.id ?? null,
      projectPath: this.project?.path ?? null,
      pid: this.proc?.pid ?? null,
      session: this.endpoint?.snapshot() ?? {
        state: 'idle',
        sessionId: null,
        editorPid: null,
        pluginVersion: null,
        godotVersion: null,
        projectPath: null,
        readiness: null
      }
    }
  }

  async start(project: ProjectRow): Promise<SupervisorStatus> {
    if (!existsSync(path.join(project.path, 'project.godot'))) {
      throw new GatewayError(ErrorCode.ProjectInvalid, `项目目录缺 project.godot: ${project.path}`)
    }
    this.stopIfRunning('switch project')

    const endpoint = this.ensureEndpoint()
    endpoint.listen()

    this.stopping = false
    this.project = project
    this.spawnEditor()

    try {
      await endpoint.waitReady(READY_TIMEOUT_MS)
    } catch (e) {
      this.stopIfRunning('editor ready timeout')
      throw e
    }

    // 编辑器启动早期 readiness 可能是 importing；轮询至 ready（已项目预导入，通常很快）
    await this.waitReadinessReady()

    touchProject(this.db, project.id)
    const st = this.status()
    logger.info('editor ready', { projectId: project.id, pid: st.pid, readiness: st.session.readiness })
    return st
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.stopIfRunning('editor_stop')
  }

  /** godot-ai 命令调用（editor_call 工具与内部轮询共用）。 */
  call(command: string, params: Record<string, unknown>, timeoutMs?: number): Promise<{ data: unknown; readiness: string }> {
    const endpoint = this.endpoint
    if (endpoint === null) {
      return Promise.reject(new GatewayError(ErrorCode.EditorDown, 'godot-ai 端点未启动（先 editor_start）'))
    }
    return endpoint.call(command, params, timeoutMs)
  }

  dispose(): void {
    this.stopping = true
    this.stopIfRunning('gateway dispose')
    this.endpoint?.stop()
  }

  // ---- 内部 ----

  private ensureEndpoint(): GodotAIEndpoint {
    if (this.endpoint !== null) return this.endpoint
    this.capability = generateCapability()
    const capDir = capabilityDir(this.localAppData())
    const recordFile = writeCapabilityRecord(this.capability, capDir, this.cfg.godotAiHttpPort)
    logger.info('capability record published', { file: recordFile })
    this.endpoint = new GodotAIEndpoint(this.capability, this.cfg.godotAiWsPort, {
      onDown: () => {
        // 会话断开且非主动停止 → fail-fast 由 exit/重启策略接管；这里只留痕
        if (!this.stopping) logger.warn('godot-ai session lost while editor expected running')
      }
    })
    return this.endpoint
  }

  private localAppData(): string {
    const lad = process.env['LOCALAPPDATA']?.trim()
    if (!lad) throw new GatewayError(ErrorCode.BadRequest, 'LOCALAPPDATA 未设置，无法写 capability record')
    return lad
  }

  private spawnEditor(): void {
    const env = { ...process.env, GODOT_AI_ALLOW_HEADLESS: '1' }
    const proc = spawn(this.cfg.godotExe, ['--headless', '--editor', '--path', this.project!.path], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: false
    })
    this.proc = proc
    const pid = proc.pid
    if (pid === undefined) {
      throw new GatewayError(ErrorCode.GodotSpawnFailed, 'headless editor spawn 未返回 pid')
    }
    let errTail = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      logger.debug('[editor]', chunk.toString('utf-8').trimEnd())
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      errTail = (errTail + chunk.toString('utf-8')).slice(-OUT_TAIL_CAP)
    })
    proc.on('error', (e) => logger.error('headless editor spawn error', String(e)))
    proc.on('exit', (code, signal) => {
      const wasCurrent = this.proc === proc
      this.proc = null
      if (!wasCurrent) return
      if (this.stopping) {
        logger.info('headless editor stopped', { pid, code, signal })
        return
      }
      logger.error('headless editor died unexpectedly', { pid, code, signal, stderrTail: errTail.slice(-2000) })
      this.endpoint?.dropSession(`editor process exited (code=${String(code)})`)
      this.scheduleRestart()
    })
    logger.info('headless editor spawned', { pid, project: this.project!.path })
  }

  private scheduleRestart(): void {
    const now = Date.now()
    this.restartTimestamps = this.restartTimestamps.filter((t) => now - t < RESTART_WINDOW_MS)
    this.restartTimestamps.push(now)
    if (this.restartTimestamps.length > RESTART_MAX) {
      logger.error('editor restart budget exhausted (E_EDITOR_DOWN)', { restarts: this.restartTimestamps.length })
      this.stopping = true
      this.project = null
      return
    }
    const project = this.project
    if (project === null) return
    logger.warn('editor auto-restart', { attempt: this.restartTimestamps.length, project: project.path })
    setTimeout(() => {
      if (this.stopping || this.proc !== null || this.project !== project) return
      try {
        this.spawnEditor()
        void this.endpoint?.waitReady(READY_TIMEOUT_MS).then(() => this.waitReadinessReady()).catch((e) => {
          logger.error('editor restart failed to become ready', String(e))
          this.endpoint?.dropSession('restart not ready')
          this.stopping = true
        })
      } catch (e) {
        logger.error('editor restart spawn failed', String(e))
        this.stopping = true
      }
    }, 2_000)
  }

  private async waitReadinessReady(): Promise<string> {
    const deadline = Date.now() + READINESS_SETTLE_TIMEOUT_MS
    for (;;) {
      let readiness = 'unknown'
      try {
        const res = await this.call('get_editor_state', {}, 8_000)
        readiness = typeof res.readiness === 'string' ? res.readiness : 'unknown'
        if (readiness === 'ready') return readiness
        logger.debug('editor readiness pending', { readiness })
      } catch (e) {
        // 端点断开/超时：让 waitReady 与 exit 事件处理死亡路径；这里继续轮询直至超时
        logger.debug('readiness poll error', String(e))
      }
      if (Date.now() >= deadline) {
        throw new GatewayError(ErrorCode.EditorDown, `编辑器 readiness 未就绪（最后=${readiness}，等待 ${String(READINESS_SETTLE_TIMEOUT_MS)}ms）`)
      }
      await new Promise((r) => setTimeout(r, READINESS_POLL_MS))
    }
  }

  private stopIfRunning(reason: string): void {
    const proc = this.proc
    this.proc = null
    this.endpoint?.dropSession(reason)
    if (proc === null) return
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill() // Windows = TerminateProcess；只按显式 PID（R6）
    }
    logger.info('headless editor stop requested', { reason, pid: proc.pid })
  }
}
