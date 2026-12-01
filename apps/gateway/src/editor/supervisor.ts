/**
 * headless 编辑器看护：`godot --headless --editor --path <project>`（唯一 opt-in
 * env `GODOT_AI_ALLOW_HEADLESS=1`，protocol.md §4）由 gateway 常驻看护为不可见后端。
 *
 * 失联即 E_EDITOR_DOWN fail-fast（PLAN 组件职责）；崩溃有界重启（5 分钟内 3 次）；
 * 换项目先停旧实例；只按显式 PID 终止（R6）。
 */

import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import { localAppData } from '../config'
import { capabilityDir, generateCapability, writeCapabilityRecord, type CapabilityRecord } from '../godotai/capability'
import { GodotAIEndpoint, type SessionSnapshot } from '../godotai/session'
import { ErrorCode, GatewayError } from '../errors'
import { logger } from '../logger'
import type { ActiveProject } from '../runtime'
import { killProcessTree } from '../godot/bin'

const READY_TIMEOUT_MS = 60_000
const READINESS_POLL_MS = 1_000
const READINESS_SETTLE_TIMEOUT_MS = 120_000
const RESTART_WINDOW_MS = 5 * 60_000
const RESTART_MAX = 3

const OUT_TAIL_CAP = 8000

/**
 * headless 编辑器失焦轮询的根因开关：`import_resources_when_unfocused=true` 时编辑器失焦期间
 * 每 ~0.5s scan_changes() 一次（上游 issue godotengine/godot#94188「每秒两次轮询」）；
 * headless 编辑器永远失焦 → 轮询永久运行，`is_scanning()` 每 ~497ms 短暂为 true，
 * 插件即发出 readiness_changed importing→ready 事件对（实测空闲 30s 约 60 条）。
 * 该设置无 env/命令行覆盖（引擎对未知 CLI 参数静默忽略），只能经 editor settings 文件控制。
 */
const UNFOCUSED_IMPORT_KEY = 'interface/editor/behavior/import_resources_when_unfocused'
const ISOLATED_EDITOR_DATA_ROOT = 'editor-data'

/**
 * 把 editor settings 文本中的失焦导入轮询强制为 false（其余键原样保留）。
 * 键缺失时插入 [resource] 段首；无 [resource] 段（非引擎写出的怪文件）原样返回，
 * 调用方据此放弃补丁、保留原文件内容——不硬造一个引擎可能拒载的文件。
 */
export function patchUnfocusedImport(source: string): string {
  const re = /^(\s*)interface\/editor\/behavior\/import_resources_when_unfocused\s*=\s*.*$/m
  if (re.test(source)) return source.replace(re, `$1${UNFOCUSED_IMPORT_KEY} = false`)
  if (/^\[resource\]\s*$/m.test(source)) {
    return source.replace(/^\[resource\]\s*$/m, `[resource]\n${UNFOCUSED_IMPORT_KEY} = false`)
  }
  return source
}

/** 供 spawn 编辑器使用的隔离 APPDATA 目录（每项目一份；引擎在其下自拼 Godot 段）。 */
function isolatedEditorAppData(projectId: string): string {
  return path.join(localAppData(), 'anfogame', ISOLATED_EDITOR_DATA_ROOT, projectId)
}

/**
 * 准备隔离的编辑器数据目录：从用户全局 editor settings（editor_settings-4*.tres 取 mtime 最新）
 * 复制一份并强制失焦轮询为 false。其余配置（插件端口/服务器 launch mode/localization）原样保留，
 * headless 行为与真机一致；多实例各持一份，顺带消除并行编辑器共写全局 tres 的争用。
 * 全局无 settings 文件时跳过复制——引擎在隔离目录自建默认，默认即关闭该轮询（上游 ed54096）。
 * 返回应注入子进程的 APPDATA 值；全局 APPDATA 不可用时返回 ''（不隔离，保留现状）。
 */
function prepareIsolatedEditorData(project: ActiveProject): string {
  const userAppData = process.env['APPDATA']?.trim() || ''
  if (userAppData === '') {
    logger.warn('headless editor isolation skipped: APPDATA 未设置（失焦轮询刷屏将保留）')
    return ''
  }
  const appData = isolatedEditorAppData(project.id)
  const godotDir = path.join(appData, 'Godot')
  mkdirSync(godotDir, { recursive: true })
  const srcDir = path.join(userAppData, 'Godot')
  let picked: { file: string; mtimeMs: number } | null = null
  if (existsSync(srcDir)) {
    for (const name of readdirSync(srcDir)) {
      if (!/^editor_settings-4.*\.tres$/.test(name)) continue
      const full = path.join(srcDir, name)
      const mtimeMs = statSync(full).mtimeMs
      if (picked === null || mtimeMs > picked.mtimeMs) picked = { file: full, mtimeMs }
    }
  }
  if (picked === null) {
    logger.info('headless editor data isolated (fresh defaults; unfocused import off by default)', { appData })
    return appData
  }
  const source = readFileSync(picked.file, 'utf-8')
  const patched = patchUnfocusedImport(source)
  const dest = path.join(godotDir, path.basename(picked.file))
  writeFileSync(dest, patched, 'utf-8')
  logger.info('headless editor data isolated (settings copied, unfocused import forced off)', {
    appData,
    source: picked.file,
    dest,
    changed: patched !== source
  })
  return appData
}

export interface SupervisorStatus {
  running: boolean
  projectId: string | null
  projectPath: string | null
  pid: number | null
  session: SessionSnapshot
}

export class EditorSupervisor {
  private proc: ChildProcess | null = null
  private project: ActiveProject | null = null
  private stopping = false
  /** start 单飞闸：并发 editor_start 相互杀伤/误报成功（registry 不串行化调用）。 */
  private starting = false
  private restartTimestamps: number[] = []
  private capability: CapabilityRecord | null = null
  private endpoint: GodotAIEndpoint | null = null

  constructor(private readonly cfg: GatewayConfig) {}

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

  async start(project: ActiveProject): Promise<SupervisorStatus> {
    if (this.starting) {
      throw new GatewayError(ErrorCode.EditorDown, 'editor_start 进行中，拒绝并发启动（先等当前启动完成或 editor_stop）')
    }
    this.starting = true
    try {
      if (!existsSync(path.join(project.path, 'project.godot'))) {
        throw new GatewayError(ErrorCode.ProjectInvalid, `项目目录缺 project.godot: ${project.path}`)
      }
      // 幂等（boot 绑定单项目）：同项目已在运行 → 直接返回当前状态，不杀不重启。
      // 否则 agent 每次调用 editor_start 都会重启编辑器，造成 readiness 反复 importing/ready 刷屏。
      if (
        this.proc !== null &&
        this.proc.exitCode === null &&
        this.project?.id === project.id
      ) {
        return this.status()
      }
      await this.stopIfRunning('switch project')

      const endpoint = this.ensureEndpoint()
      endpoint.listen()

      this.stopping = false
      this.project = project
      this.spawnEditor()

      try {
        await endpoint.waitReady(READY_TIMEOUT_MS)
      } catch (e) {
        await this.stopIfRunning('editor ready timeout')
        throw e
      }

      // 编辑器启动早期 readiness 可能是 importing；轮询至 ready（已项目预导入，通常很快）
      try {
        await this.waitReadinessReady()
      } catch (e) {
        // 与 waitReady 超时路径对称：失败即停进程，不留半开状态
        await this.stopIfRunning('editor readiness timeout')
        throw e
      }

      const st = this.status()
      logger.info('editor ready', { projectId: project.id, pid: st.pid, readiness: st.session.readiness })
      return st
    } finally {
      this.starting = false
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    await this.stopIfRunning('editor_stop')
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
    void this.stopIfRunning('gateway dispose')
    this.endpoint?.stop()
  }

  // ---- 内部 ----

  private ensureEndpoint(): GodotAIEndpoint {
    if (this.endpoint !== null) return this.endpoint
    this.capability = generateCapability()
    const capDir = capabilityDir(localAppData())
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

  private spawnEditor(): void {
    const project = this.project
    if (project === null) throw new GatewayError(ErrorCode.Internal, 'spawnEditor 时无活动项目')
    // 端口按实例注入（多项目并行）：插件注入时补丁支持 GODOT_AI_HTTP_PORT/WS_PORT env 覆盖
    // EditorSettings（其唯一端口源是用户级全局文件，见 vendored client_configurator.gd）
    // APPDATA 隔离：headless 编辑器永不获焦，全局 import_resources_when_unfocused=true 会让
    // 失焦轮询永久运行（readiness_changed 刷屏根因）——隔离目录内的补丁副本恒关闭该轮询
    const isolatedAppData = prepareIsolatedEditorData(project)
    const env = {
      ...process.env,
      ...(isolatedAppData !== '' ? { APPDATA: isolatedAppData } : {}),
      GODOT_AI_ALLOW_HEADLESS: '1',
      GODOT_AI_HTTP_PORT: String(this.cfg.godotAiHttpPort),
      GODOT_AI_WS_PORT: String(this.cfg.godotAiWsPort)
    }
    const proc = spawn(this.cfg.godotExe, ['--headless', '--editor', '--path', project.path], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: false
    })
    this.proc = proc
    const pid = proc.pid
    if (pid === undefined) {
      this.proc = null
      throw new GatewayError(ErrorCode.GodotSpawnFailed, 'headless editor spawn 未返回 pid')
    }
    let errTail = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      logger.debug('[editor]', chunk.toString('utf-8').trimEnd())
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      errTail = (errTail + chunk.toString('utf-8')).slice(-OUT_TAIL_CAP)
    })
    proc.on('error', (e) => {
      // spawn 失败（ENOENT 等）只发 error 不发 exit：按死亡处理，否则 status.running 永久为 true
      logger.error('headless editor spawn error', String(e))
      if (this.proc !== proc) return
      this.proc = null
      this.endpoint?.dropSession('editor spawn failed')
      if (!this.stopping) this.scheduleRestart()
    })
    proc.on('exit', (code, signal) => {
      // 旧代进程的退出事件不得触碰当前引用（换项目后新进程失控/重启失效的根因）
      if (this.proc !== proc) return
      this.proc = null
      if (this.stopping) {
        logger.info('headless editor stopped', { pid, code, signal })
        return
      }
      logger.error('headless editor died unexpectedly', { pid, code, signal, stderrTail: errTail.slice(-2000) })
      this.endpoint?.dropSession(`editor process exited (code=${String(code)})`)
      this.scheduleRestart()
    })
    logger.info('headless editor spawned', { pid, project: project.path })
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

  private async stopIfRunning(reason: string): Promise<void> {
    const proc = this.proc
    this.proc = null
    this.endpoint?.dropSession(reason)
    if (proc === null) return
    if (proc.exitCode === null && proc.signalCode === null) {
      const pid = proc.pid
      if (pid !== undefined) {
        proc.kill() // 即时信号；只按显式 PID（R6）
        killProcessTree(pid) // Windows 连带子进程树（run_project 派生的游戏进程不留孤儿）
        // 等待退出（≤3s）：避免新旧编辑器短暂并存争写 .godot 导入缓存
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 3_000)
          proc.once('exit', () => {
            clearTimeout(t)
            resolve()
          })
        })
      }
    }
    logger.info('headless editor stop requested', { reason, pid: proc.pid })
  }
}
