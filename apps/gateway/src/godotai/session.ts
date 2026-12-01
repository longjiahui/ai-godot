/**
 * godot-ai WS 端点与活动会话：gateway 作为 WS listener（插件拨入）。
 * 规格见 apps/gateway/docs/protocol.md §1/§3/§8：
 * - 就绪判定 = handshake_ack 发送成功且会话 publish
 * - 握手 5s 超时；预认证帧 ≤8KiB、认证后 ≤4MiB；重复 session_id close 4001
 * - pending 上限 per-connection 32（超限拒绝）；断线 fail 全部 in-flight
 * - 发送腿超时 ≠ 可安全重试（调用方自行决定，gateway 不自动重试变更类命令）
 */

import { randomBytes } from 'node:crypto'
import type { ServerWebSocket } from 'bun'
import type { CapabilityRecord } from './capability'
import { ErrorCode, GatewayError } from '../errors'
import { logger } from '../logger'
import { evaluateLoopback } from './origin-guard'
import {
  SERVER_VERSION,
  assertFiniteParams,
  constantTimeEquals,
  expectedClientProof,
  HandshakeReject,
  newNonce,
  parseAuthHello,
  parseAuthResponse,
  proofEquals,
  serverProof,
  strictJsonParse
} from './handshake'

const HANDSHAKE_TIMEOUT_MS = 5_000
const FRAME_PRE_AUTH_MAX = 8 * 1024
const FRAME_POST_AUTH_MAX = 4 * 1024 * 1024
const PENDING_CAP = 32
const DEFAULT_CALL_TIMEOUT_MS = 10_000

export interface SessionSnapshot {
  state: 'idle' | 'handshaking' | 'ready'
  sessionId: string | null
  editorPid: number | null
  pluginVersion: string | null
  godotVersion: string | null
  projectPath: string | null
  readiness: string | null
}

interface PendingCall {
  resolve: (value: { data: unknown; readiness: string }) => void
  reject: (e: GatewayError) => void
  timer: ReturnType<typeof setTimeout>
}

interface CommandResponse {
  request_id: string
  status: 'ok' | 'error'
  data?: unknown
  error?: { code: string; message: string; data?: unknown } | null
  readiness?: string
  error_watermark?: Record<string, unknown>
}

type Ws = ServerWebSocket<LiveSession>

/**
 * 上游版本门（websocket.py:96-105）：要求 major==4 且 minor>=7，且 minor 后必须是
 * `.`/`-` 或行尾——拒绝 "4.7abc"、"5.0" 这类形状。
 */
function godotAtLeast47(version: string): boolean {
  const m = /^4\.(\d+)(?:[.\-]|$)/.exec(version)
  return m !== null && Number(m[1]) >= 7
}

/**
 * 单条插件连接：握手状态机 + pending 表。
 * Bun upgrade 需要先创建 data 对象再拿到 ws 实例：构造后由 websocket.open 调 bind()。
 */
export class LiveSession {
  state: 'handshaking' | 'ready' = 'handshaking'
  sessionId: string | null = null
  editorPid: number | null = null
  pluginVersion: string | null = null
  godotVersion: string | null = null
  projectPath: string | null = null
  readiness: string | null = null
  /** 断开事件只向端点上报一次（dropSession→close→close 回调会二次进入 handleDown）。 */
  downNotified = false

  private ws: Ws | null = null
  private readonly pending = new Map<string, PendingCall>()
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private readonly serverNonce = newNonce()
  private helloClientNonce: string | null = null

  constructor(
    private readonly capability: CapabilityRecord,
    private readonly onReady: (s: LiveSession) => void
  ) {
    this.handshakeTimer = setTimeout(() => {
      this.close(1008, 'handshake timeout')
    }, HANDSHAKE_TIMEOUT_MS)
  }

  /** websocket.open 时绑定真实 socket。 */
  bind(ws: Ws): void {
    this.ws = ws
  }

  snapshotState(): 'handshaking' | 'ready' {
    return this.state
  }

  /** 发出命令并等待响应（响应腿超时按 request_id 作废）。 */
  call(command: string, params: Record<string, unknown>, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<{ data: unknown; readiness: string }> {
    if (this.state !== 'ready' || this.ws === null) {
      return Promise.reject(new GatewayError(ErrorCode.EditorDown, 'godot-ai 会话未就绪（握手未完成或已断开）'))
    }
    if (this.pending.size >= PENDING_CAP) {
      return Promise.reject(new GatewayError(ErrorCode.EditorDown, `pending 命令超过上限 ${String(PENDING_CAP)}`, { upstream: 'TRANSPORT_OVERLOADED' }))
    }
    try {
      assertFiniteParams(params)
    } catch (e) {
      return Promise.reject(new GatewayError(ErrorCode.BadRequest, e instanceof Error ? e.message : String(e)))
    }
    const request_id = randomBytes(16).toString('hex')
    const ws = this.ws
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id)
        reject(new GatewayError(ErrorCode.Timeout, `godot-ai 命令响应超时（${String(timeoutMs)}ms）: ${command}`, { request_id }))
      }, timeoutMs)
      this.pending.set(request_id, { resolve, reject, timer })
      const hasParams = typeof params === 'object' && params !== null && Object.keys(params).length > 0
      const frame = hasParams ? JSON.stringify({ request_id, command, params }) : JSON.stringify({ request_id, command })
      logger.debug('godot-ai send', { command, request_id })
      try {
        ws.send(frame)
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(request_id)
        reject(new GatewayError(ErrorCode.EditorDown, `发送失败（会话可能已断开）: ${String(e)}`))
      }
    })
  }

  failAllPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new GatewayError(ErrorCode.EditorDown, `godot-ai 会话断开，命令作废: ${reason}`, { request_id: id }))
    }
    this.pending.clear()
  }

  disposeLocally(): void {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
    this.failAllPending('session disposed')
  }

  close(code: number, reason: string): void {
    try {
      this.ws?.close(code, reason)
    } catch {
      // 已断开：忽略
    }
  }

  handleMessage(raw: string): void {
    // 上游按 UTF-8 字节计帧上限（websocket.py:242），不能用 string.length（UTF-16 code unit）
    if (this.state === 'handshaking') {
      if (Buffer.byteLength(raw, 'utf8') > FRAME_PRE_AUTH_MAX) {
        this.close(1009, 'pre-auth frame too large')
        return
      }
      this.handleHandshakeFrame(raw)
      return
    }
    if (Buffer.byteLength(raw, 'utf8') > FRAME_POST_AUTH_MAX) {
      // 上游 transport 超限即断（websockets max_size），不丢帧续连
      this.close(1009, 'post-auth frame too large')
      return
    }
    this.handleCommandFrame(raw)
  }

  private handleHandshakeFrame(raw: string): void {
    let parsed: unknown
    try {
      parsed = strictJsonParse(raw)
    } catch (e) {
      this.close(1008, `malformed handshake JSON: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    const frameType = (parsed as Record<string, unknown> | null)?.['type']
    try {
      if (frameType === 'auth_hello') {
        const hello = parseAuthHello(parsed)
        this.helloClientNonce = hello.client_nonce
        const proof = serverProof(this.capability.websocket, hello.client_nonce, this.serverNonce, SERVER_VERSION)
        // challenge：键集精确 6 键（多一键插件即断连）
        this.ws?.send(
          JSON.stringify({
            type: 'auth_challenge',
            protocol_version: 2,
            client_nonce: hello.client_nonce,
            server_nonce: this.serverNonce,
            server_version: SERVER_VERSION,
            server_proof: proof
          })
        )
        return
      }
      if (frameType === 'auth_response') {
        const resp = parseAuthResponse(parsed)
        if (this.helloClientNonce === null || resp.client_nonce !== this.helloClientNonce) {
          throw new Error('client_nonce 与 auth_hello 不一致')
        }
        if (resp.server_nonce !== this.serverNonce) throw new Error('server_nonce 回显不一致')
        // proof-first（上游刻意先验证再暴露版本门差异，websocket.py:492-498）
        const expected = expectedClientProof(
          this.capability.websocket,
          resp.client_nonce,
          this.serverNonce,
          SERVER_VERSION,
          resp.session_id,
          resp.godot_version,
          resp.project_path,
          resp.plugin_version,
          resp.readiness,
          resp.editor_pid,
          resp.server_launch_mode
        )
        if (!proofEquals(resp.client_proof, expected)) {
          this.close(4003, 'client_proof mismatch')
          return
        }
        if (!godotAtLeast47(resp.godot_version)) {
          this.close(4002, `Godot ${resp.godot_version} < 4.7 not supported`)
          return
        }
        if (resp.plugin_version !== SERVER_VERSION) {
          // 版本门（§5）字符串精确相等；与上游 server 角色行为对齐（websocket.py:539-543）：
          // 不断开，由插件 lifecycle 转 BLOCKED 并给出「Choose Replace」可操作出路，
          // 避免这里主动断开引发重连循环 + 误导性 ws_auth_failed 诊断
          logger.warn('godot-ai plugin_version mismatch', { plugin: resp.plugin_version, gateway: SERVER_VERSION })
        }
        if (this.liveDuplicate(resp.session_id)) {
          this.close(4001, `duplicate session_id: ${resp.session_id}`)
          return
        }
        this.sessionId = resp.session_id
        this.editorPid = resp.editor_pid
        this.pluginVersion = resp.plugin_version
        this.godotVersion = resp.godot_version
        this.projectPath = resp.project_path
        this.readiness = resp.readiness
        // ack：键集精确 3 键；发送成功后置 ready（publish 语义，§8.1 就绪判定）
        this.ws?.send(JSON.stringify({ type: 'handshake_ack', protocol_version: 2, server_version: SERVER_VERSION }))
        this.state = 'ready'
        if (this.handshakeTimer !== null) {
          clearTimeout(this.handshakeTimer)
          this.handshakeTimer = null
        }
        this.onReady(this)
        return
      }
      this.close(4002, `unexpected frame during handshake: ${String(frameType)}`)
    } catch (e) {
      if (e instanceof HandshakeReject) {
        this.close(e.closeCode, `handshake rejected: ${e.message}`)
        return
      }
      this.close(4003, `handshake rejected: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  private liveDuplicate: (sessionId: string) => boolean = () => false
  /** 端点注入重复 session_id 检查（close 4001 语义）。 */
  setDuplicateCheck(fn: (sessionId: string) => boolean): void {
    this.liveDuplicate = fn
  }

  private handleCommandFrame(raw: string): void {
    let parsed: unknown
    try {
      parsed = strictJsonParse(raw)
    } catch (e) {
      // 编解码失败的单帧不拆会话（§8.3）：丢帧告警
      logger.warn('godot-ai inbound frame JSON parse failed, dropped', { error: String(e) })
      return
    }
    if (parsed === null || typeof parsed !== 'object') {
      logger.warn('godot-ai inbound frame not an object, dropped')
      return
    }
    const obj = parsed as Record<string, unknown>
    if (obj['type'] === 'event') {
      // debug 级：插件事件含 readiness_changed（编辑器每次文件系统扫描都翻转 importing→ready），
      // info 回显即日志刷屏（上游 #626 同款结论：ring-buffer only）。异常路径另有专门日志。
      logger.debug('godot-ai event', { event: obj['event'], data: obj['data'] })
      return
    }
    const requestId = obj['request_id']
    if (typeof requestId !== 'string') {
      logger.warn('godot-ai inbound response without request_id, dropped')
      return
    }
    const pending = this.pending.get(requestId)
    if (pending === undefined) {
      logger.warn('godot-ai response for unknown request_id', { request_id: requestId })
      return
    }
    this.pending.delete(requestId)
    clearTimeout(pending.timer)
    const resp = parsed as unknown as CommandResponse
    const readiness = typeof resp.readiness === 'string' ? resp.readiness : (this.readiness ?? 'ready')
    // 回写快照：命令响应恒携带信封级 readiness（插件 dispatcher 盖章），这是握手后唯一的状态源；
    // 不回写则 snapshot()/editor_status 恒显示握手时的陈旧值（实测 editor_start 返回已完成仍显 importing）
    if (typeof resp.readiness === 'string') this.readiness = resp.readiness
    if (resp.status !== 'ok') {
      const err = resp.error
      const code = err?.code ?? 'INTERNAL_ERROR'
      const message = err?.message ?? 'unknown upstream error'
      pending.reject(new GatewayError(ErrorCode.GodotAI, `${code}: ${message}`, { data: err?.data, readiness }))
      return
    }
    // 上游 deferred 命令的 {"_deferred": true} 哨兵被 dispatcher 内部消费、从不上线
    // （dispatcher.gd:264,298-307：tick() 对哨兵跳过自动回包）；最终帧经
    // send_deferred_response 携带同一 request_id 结算 pending（connection.gd:921-940）。
    // gateway 只需维持 pending 表到最终帧或响应腿超时（protocol.md §2.6），无哨兵分支。
    pending.resolve({ data: resp.data ?? {}, readiness })
  }
}

export interface EndpointEvents {
  onReady?: (s: LiveSession) => void
  onDown?: (s: LiveSession | null, code: number, reason: string) => void
}

interface ReadyWaiter {
  waiter: { resolve: () => void; reject: (e: GatewayError) => void }
}

/** godot-ai 端点：WS listener + 会话簿记（capability record 发布由 supervisor 负责）。 */
export class GodotAIEndpoint {
  private server: Bun.Server<LiveSession> | null = null
  private session: LiveSession | null = null
  private readonly liveSessionIds = new Set<string>()
  private readonly readyWaiters: ReadyWaiter[] = []

  constructor(
    private readonly capability: CapabilityRecord,
    private readonly wsPort: number,
    private readonly events: EndpointEvents = {}
  ) {}

  /** 启动 WS listener（127.0.0.1，仅 IPv4 回环；插件无 path，任意路径升级）。 */
  listen(): void {
    if (this.server !== null) return
    const self = this
    this.server = Bun.serve<LiveSession>({
      hostname: '127.0.0.1',
      port: this.wsPort,
      fetch(req, srv) {
        // 回环 origin guard（承上游 origin_guard.py 回环子集）：loopback ≠ 认证，
        // 先拒 DNS rebinding / 浏览器探活请求，不产生会话
        if (
          !evaluateLoopback({
            host: req.headers.get('host'),
            origin: req.headers.get('origin'),
            secFetchSite: req.headers.get('sec-fetch-site')
          })
        ) {
          return new Response('forbidden (loopback origin guard)', { status: 403 })
        }
        const session = new LiveSession(self.capability, (s) => self.handleReady(s))
        session.setDuplicateCheck((id) => self.liveSessionIds.has(id))
        const upgraded = srv.upgrade(req, { data: session })
        if (upgraded) return
        return new Response('godot-ai websocket endpoint (loopback only)', { status: 426 })
      },
      websocket: {
        open(ws) {
          ws.data.bind(ws)
          logger.info('godot-ai plugin dial-in')
        },
        message(ws, message) {
          if (typeof message !== 'string') {
            ws.close(1008, 'binary frames refused')
            return
          }
          ws.data.handleMessage(message)
        },
        close(ws, code, reason) {
          ws.data.disposeLocally()
          self.handleDown(ws.data, code, reason ?? 'closed')
        }
      }
    })
    logger.info('godot-ai ws endpoint listening', { port: this.wsPort })
  }

  /** /godot-ai/status 载荷（instance_id 必须等于 record 的 instance_nonce，插件据此校验占用者身份）。 */
  statusPayload(): Record<string, unknown> {
    return {
      name: 'godot-ai',
      server_version: SERVER_VERSION,
      ws_port: this.wsPort,
      instance_id: this.capability.instance_nonce
    }
  }

  verifyHttpBearer(token: string): boolean {
    // capability bearer 用常数时间比较（与 gateway token 同标准）
    return constantTimeEquals(token, this.capability.http)
  }

  snapshot(): SessionSnapshot {
    const s = this.session
    return {
      state: s === null ? 'idle' : s.snapshotState(),
      sessionId: s?.sessionId ?? null,
      editorPid: s?.editorPid ?? null,
      pluginVersion: s?.pluginVersion ?? null,
      godotVersion: s?.godotVersion ?? null,
      projectPath: s?.projectPath ?? null,
      readiness: s?.readiness ?? null
    }
  }

  /** 会话就绪时 resolve；已 ready 立即 resolve；超时或断开 reject E_EDITOR_DOWN。 */
  waitReady(timeoutMs: number): Promise<void> {
    if (this.session !== null && this.session.snapshotState() === 'ready') return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.findIndex((w) => w.waiter.reject === wrappedReject)
        if (idx >= 0) this.readyWaiters.splice(idx, 1)
        reject(new GatewayError(ErrorCode.EditorDown, `等待 godot-ai 握手就绪超时（${String(timeoutMs)}ms）`))
      }, timeoutMs)
      const wrappedResolve = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const wrappedReject = (e: GatewayError): void => {
        clearTimeout(timer)
        reject(e)
      }
      this.readyWaiters.push({ waiter: { resolve: wrappedResolve, reject: wrappedReject } })
    })
  }

  async call(command: string, params: Record<string, unknown>, timeoutMs?: number): Promise<{ data: unknown; readiness: string }> {
    const s = this.session
    if (s === null || s.snapshotState() !== 'ready') {
      throw new GatewayError(ErrorCode.EditorDown, '无已就绪的 godot-ai 会话（先 editor_start）')
    }
    return s.call(command, params, timeoutMs)
  }

  /** 主动丢弃当前会话（supervisor 停止/换项目时调用）。 */
  dropSession(reason: string): void {
    const s = this.session
    if (s === null) return
    s.disposeLocally()
    s.close(1000, reason)
    this.session = null
  }

  stop(): void {
    this.dropSession('endpoint stopped')
    this.server?.stop(true)
    this.server = null
  }

  private handleReady(s: LiveSession): void {
    // 二次拨入：先标记新会话再弃旧，旧会话的断开事件不得顶掉新会话/误拒 waiter
    const prev = this.session
    this.session = s
    if (prev !== null && prev !== s) this.dropSession('superseded by newer plugin session')
    if (s.sessionId !== null) this.liveSessionIds.add(s.sessionId)
    logger.info('godot-ai session ready', {
      session_id: s.sessionId,
      editor_pid: s.editorPid,
      plugin_version: s.pluginVersion,
      project: s.projectPath
    })
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length)
    for (const w of waiters) w.waiter.resolve()
    this.events.onReady?.(s)
  }

  private handleDown(s: LiveSession, code: number, reason: string): void {
    if (s.downNotified) return
    s.downNotified = true
    s.disposeLocally()
    if (s.sessionId !== null) this.liveSessionIds.delete(s.sessionId)
    // 只有活动会话断开才 fail waiter；被顶掉的旧会话断开不影响新会话
    if (this.session !== s) return
    this.session = null
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length)
    for (const w of waiters) {
      w.waiter.reject(new GatewayError(ErrorCode.EditorDown, `godot-ai 会话断开（close ${String(code)}）: ${reason}`))
    }
    logger.warn('godot-ai session down', { code, reason })
    this.events.onDown?.(s, code, reason)
  }
}
