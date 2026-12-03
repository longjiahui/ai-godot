/**
 * ChatService：壳内 chat agent 的主进程编排（M3）。
 *
 * - agent 模式：Cline SDK 轻量 Agent，连接参数由发送载荷指定（输入区模型选择器 per-send 选择、
 *   发送时生效；连接 CRUD 跨项目共享落 ~/.anfogame/connectors.json，apiKey safeStorage 加密，
 *   enabled 字段控制是否可被选择；见 connectors.ts）。
 *   provider 白名单目录（providers.ts）定义厂商接入（providerId/默认端点/模型清单/请求体扩展），
 *   env API key 路径已退役；所选连接不存在/停用 → send 抛 E_CHAT_NO_CONNECTOR（引导重选/设置）。
 *   厂商私有请求体参数经 gateway providerConfig 注入 scoped fetch 实现（AI SDK openai-compatible
 *   参数白名单固定、无请求体扩展口）：如 MiniMax reasoning_split=true 让思考走 reasoning_content
 *   分离字段（缺省以 <think> 标签内嵌 content，SDK 不解析该标签会污染正文；AI SDK 原生把分离字段
 *   流转为 reasoning 事件，投影/渲染链路零改动）。
 *   工具面 = gateway 聚合工具（经 GatewayClient HTTP 出站，结构化错误回传模型）
 *   + MCP server 工具（两层配置合并，`<server>__<tool>` 命名，per-server 连接隔离）
 *   + load_skill（skills 三根目录发现，beforeRun 每轮注入索引；见 mcp-config/mcp-controller/skills-controller）；
 *   gateway 是项目配套（boot 绑定本窗项目），工具面无 projectId 入参、作用域由 gateway 承担。
 *   图片附件：send 载荷 images（path/dataUrl 判别）→ images.ts 归一化（magic bytes 嗅探 + 限额
 *   fail-fast）→ AgentMessage(user) content 混排 image parts（统一 dataUrl；SDK/AI SDK 转
 *   image_url 发多模态端点）；附件名随 metadata.imageNames 落快照（投影回显对齐）。
 *   Agent 每 send 重建（连接参数按次解析、发送时生效；构造廉价，MCP 控制器独立复用，
 *   历史快照 restore 播种零损失），所选连接失效抛 E_CHAT_NO_CONNECTOR、
 *   MCP 配置文件损坏抛 E_CHAT_MCP_CONFIG（fail-fast，不阻塞壳其余功能）。
 *   gateway sidecar 同样惰性 ensure（每 workspace 实例独立 spawn，端口由壳分配）。
 * - mock 模式：显式 ANFOGAME_CHAT_MODE=mock 进入（P0 冒烟专用，合成 ChatEvent 流验证 IPC 全链），
 *   绝不作为配置缺失时的静默兜底；thread API 走内存假会话（不触碰 gateway，多会话同机制）。
 * - run 单飞是会话（thread）级的：同会话运行中再 send 拒绝 E_CHAT_RUNNING；两会话可并行 run
 *   （runState Map 按 threadId 键控，事件/活投影/中止/快照互不串台）；一切 run 有终态。
 *   thread 写操作仅目标会话在跑时拒绝（归档/删除）；设置类操作（连接/MCP/agent-reload）运行中放行
 *   ——MCP 控制器替换为「写盘即时 + 旧控制器延迟销毁」（在途 run 的工具闭包引用旧控制器，
 *   挂 pendingMcpDisposals，最后一个 run 终态统一 dispose；下次 send ensureMcp 以新配置重建）。
 *   已知边界（v1 接受）：同项目并行会话共享 Godot 编辑器实例与项目文件系统，操作序列可能交错。
 * - 标题落定：run 终态 main 单点（占位标题 + 快照首条真实用户文本 → 截断改名；mock 同机制内存改名），
 *   失败仅留痕；renderer 不改名，run-finished 后重拉会话列表收敛显示。
 * - 会话恒项目绑定（创建时必传 projectId）；持久化 SSOT = gateway SQLite（AgentRuntimeStateSnapshot
 *   全量 JSON，run 终态整体覆盖，自收敛）；agent.restore() 从快照播种，渲染投影由 snapshot.ts 派生。
 */

import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Agent, Llms, createTool, parseMcpServerRegistration, type AgentTool } from '@cline/sdk'
import type { AgentMessage } from '@cline/agents'
import type { ChatThreadMetaDto } from '@anfogame/gateway/api'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type {
  ChatEvent,
  ChatImagePart,
  ChatProjection,
  ChatRunStatus,
  ChatSendImage,
  ChatThreadMeta,
  ChatThreadPayload,
  ChatThreadsListPayload,
  ConnectorSaveInput,
  ConnectorTestResult,
  ConnectorView,
  McpConfigLayer,
  McpConfigPayload,
  McpServerEntryDto,
  McpServerView,
  ProjectedChatEvent,
  ProviderView,
  SkillView
} from '../../shared/ipc'
import { appendUserMessage, applyChatEvent, createChatProjection } from '../../shared/chat-projection'
import { projectAgentEvent, mapRunStatus } from './events'
import { buildGatewayTools } from './gateway-tools'
import { extractSnapshotMessages, firstUserTextFromHistory, projectSnapshotMessages, snapshotLastError } from './snapshot'
import { normalizeSendImages, coerceImageMime } from './images'
import { CHAT_THREAD_PLACEHOLDER_TITLE, titleFromText } from '../../shared/title'
import { buildConnectorRecord, ConnectorsStore, maskApiKey, pickSendConnector, resolveConnectorBaseUrl, type ApiKeyCipher, type ConnectorRecord } from './connectors'
import { providerDescriptorOf, PROVIDER_CATALOG } from './providers'
import { assertValidServerName, mcpConfigPath, readLayerEntries, writeLayerConfig } from './mcp-config'
import { buildMcpController, type McpController } from './mcp-controller'
import { SkillsController, skillsRoots } from './skills-controller'
import type { GatewayClient } from '../gateway/client'
import type { GatewayManager } from '../gateway/manager'

export type ChatMode = 'mock' | 'agent'

/** ChatService 构造依赖：gateway sidecar 生命周期 + boot 绑定项目路径 + apiKey 加密实现（可选注入隔离根）。 */
export interface ChatServiceDeps {
  gateway: GatewayManager
  projectPath: string
  /** apiKey 加密实现（组合根注入：生产 safeStorage / bun 脚本与单测 plain 直通） */
  apiKeyCipher: ApiKeyCipher
  /** 用户根目录（默认 os.homedir()；脚本/测试注入临时目录隔离 ~/.anfogame 全局面） */
  homeDir?: string
}

/**
 * provider 目录驱动的请求体扩展注入（scoped fetch）：仅拦截发往该 provider 端点的 JSON POST，
 * 合并 requestBody 后转发；AI SDK 以 fetch(url, {body: string}) 形态调用。
 * 其余请求（gateway / MCP 等）与无法安全注入的形态一律原样透传，不阻断。
 */
export function createProviderFetch(baseUrl: string, requestBody: Record<string, unknown>): typeof fetch {
  const base = globalThis.fetch
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(baseUrl) || typeof init?.body !== 'string') return base(input, init)
    let parsed: unknown
    try {
      parsed = JSON.parse(init.body)
    } catch {
      // 理论不可达（AI SDK 请求体恒为 JSON.stringify 产物）；失守时不注入也不阻断，交由端点判错
      logger.warn('provider requestBody 注入跳过：请求体非 JSON', { url })
      return base(input, init)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return base(input, init)
    return base(input, { ...init, body: JSON.stringify({ ...parsed, ...requestBody }) })
  }
}

/** 环境变量读取：`env || default`（空串视为未设置）。 */
function envOr(name: string, fallback: string): string {
  return process.env[name] || fallback
}

function resolveMode(): ChatMode {
  const raw = envOr('ANFOGAME_CHAT_MODE', 'agent')
  if (raw === 'mock' || raw === 'agent') return raw
  // 配置错误立即暴露，不静默回落
  throw new Error(`ANFOGAME_CHAT_MODE 非法值: ${raw}（合法：mock | agent）`)
}

/** P0 冒烟 mock 工具：原样回显输入（clineSDK.md P0-2）。 */
function buildEchoTool(): AgentTool {
  return createTool({
    name: 'echo',
    description: 'P0 冒烟 mock 工具：原样返回输入文本。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要回显的文本' } },
      required: ['text'],
      additionalProperties: false
    },
    execute: async (input: unknown) => {
      const text = typeof (input as { text?: unknown })?.text === 'string' ? (input as { text: string }).text : ''
      return { echoed: text }
    }
  })
}

/** mock 模式合成流的节奏常量（总时长有界，杜绝永久 running）。
 *  250ms/tick = 冒烟可观测量级：工具卡等瞬态 UI 的 DOM 存续窗口 ≈ 一个 tick，
 *  必须大于 CDP 轮询周期（150ms）才能被活体断言命中（24ms 时窗口低于轮询分辨率，
 *  断言结构上不可能通过）。 */
const MOCK_TICK_MS = 250

/** agent 模式当前会话状态：元数据 + gateway session id（记账归属）+ 最近快照消息缓存。 */
interface ThreadState {
  meta: ChatThreadMeta
  sessionId: string
  history: readonly AgentMessage[]
}

/**
 * 单个在途 run 的状态（runState Map 按 threadId 键控，threadId 冗余存一份便于闭包捕获）：
 * 事件归属/活投影/中止标志/Agent 引用全部 per-run——两会话并行 run 互不串台，同会话单飞。
 */
interface RunState {
  threadId: string
  /** gateway session 归属（工具记账）；mock 模式无 gateway 恒 null */
  sessionId: string | null
  /** 活投影（agent 模式；mock 不维护——刷新恢复不回放前半段，running 归属照常透出） */
  live: ChatProjection | null
  abortRequested: boolean
  /** 本 run 的 Agent 实例（每 send 重建；abort/dispose 引用单点，无跨 send 缓存语义） */
  agent: Agent | null
  /** mock 合成流定时器（agent 模式恒 null；per-run 兜底清理，无悬挂句柄） */
  mockTimer: ReturnType<typeof setInterval> | null
  /** mock 合成流 promise 的 resolve（abort 同步收敛用；agent 模式恒 null） */
  resolveRun: (() => void) | null
}

const MOCK_THREAD_ID = 'mock-thread'
const MOCK_PROJECT_ID = 'mock-project'

/** gateway ChatThreadMetaDto → IPC ChatThreadMeta（剥 sessionId：记账面不进 renderer）。 */
function metaOf(dto: ChatThreadMetaDto): ChatThreadMeta {
  return { id: dto.id, projectId: dto.projectId, title: dto.title, createdAt: dto.createdAt, updatedAt: dto.updatedAt }
}

export class ChatService {
  private readonly mode: ChatMode
  private readonly gateway: GatewayManager
  /** boot 绑定项目路径（MCP 项目层配置 `<项目>/.anfogame/mcp.json` 与项目级 skills 根锚点） */
  private readonly projectPath: string
  private readonly onEvent: (ev: ChatEvent) => void
  /** MCP 控制器（惰性单例；配置变更即替换——旧控制器延迟销毁见 rebuildAgent；配置读取时抛 E_CHAT_MCP_CONFIG） */
  private mcp: McpController | null = null
  /** skills 控制器（run 生命周期级：每轮重扫，构造期绑定根目录） */
  private readonly skills: SkillsController
  private readonly homeDir: string
  /** connector 存储（跨项目共享全局面 ~/.anfogame/connectors.json； apiKey 经注入的加密实现落盘） */
  private readonly connectors: ConnectorsStore
  /** 在途 run 状态（按 threadId 键控；多会话并行，同会话单飞） */
  private readonly runState = new Map<string, RunState>()
  /** 等待销毁的旧 MCP 控制器（在途 run 仍引用其工具闭包；最后一个 run 终态统一 dispose） */
  private readonly pendingMcpDisposals: McpController[] = []
  /** agent 模式当前会话；null = 首次 send 时自动建 */
  private thread: ThreadState | null = null
  /** 各会话最近快照消息缓存（selectThread 装载 / run 终态更新） */
  private readonly histories = new Map<string, readonly AgentMessage[]>()
  /** mock 模式内存假会话（与 agent 模式同契约的 renderer 面，不触碰 gateway；多会话支持） */
  private readonly mockThreads = new Map<string, ChatThreadMeta>()

  constructor(deps: ChatServiceDeps, onEvent: (ev: ChatEvent) => void) {
    this.mode = resolveMode()
    this.gateway = deps.gateway
    this.projectPath = deps.projectPath
    this.onEvent = onEvent
    this.homeDir = deps.homeDir ?? os.homedir()
    this.skills = new SkillsController(skillsRoots(this.projectPath, this.homeDir))
    this.connectors = new ConnectorsStore({ rootDir: path.join(this.homeDir, '.anfogame'), cipher: deps.apiKeyCipher })
    // mock 回落会话（MOCK_THREAD_ID）不预置——惰性登记（mockMetaOf），避免 listThreads 出现幽灵占位行
    logger.info('chat service ready', { mode: this.mode, projectPath: this.projectPath })
  }

  /** mock 会话元数据（惰性登记：send 无会话回落/未知 id 补建占位条目，保证 listThreads 可见）。 */
  private mockMetaOf(threadId: string): ChatThreadMeta {
    const existing = this.mockThreads.get(threadId)
    if (existing !== undefined) return existing
    const now = new Date().toISOString()
    const meta: ChatThreadMeta = { id: threadId, projectId: MOCK_PROJECT_ID, title: CHAT_THREAD_PLACEHOLDER_TITLE, createdAt: now, updatedAt: now }
    this.mockThreads.set(threadId, meta)
    return meta
  }

  /**
   * 发送一条用户消息并驱动一次 run（连接+模型 = 载荷指定，发送时生效）；终态经 onEvent(run-finished) 通知。
   * images：可选图片附件（path/dataUrl 判别；归一化与限额校验见 images.ts，fail-fast 先于 run 启动）。
   * 目标会话 = 当前选中会话（mock 模式无会话回落 mock-thread）；同会话运行中拒绝 E_CHAT_RUNNING，
   * 其他会话在跑不受影响。runState 检查+占位在首个 await 前的同步窗口内完成，无并发竞态窗口。
   */
  async send(text: string, connectorId: string, modelId: string, images?: readonly ChatSendImage[]): Promise<void> {
    const trimmed = text.trim()
    const hasImages = images !== undefined && images.length > 0
    // 契约层允许纯图消息（AgentMessage 可只含 image parts）；UI 层另行约束（composer 要求非空文本）
    if (trimmed.length === 0 && !hasImages) throw new ServiceError('E_CHAT_EMPTY', '消息为空')
    const thread = this.thread
    if (this.mode === 'mock') {
      const threadId = thread?.meta.id ?? MOCK_THREAD_ID
      if (this.runState.has(threadId)) {
        const title = thread?.meta.title ?? this.mockMetaOf(threadId).title
        throw new ServiceError('E_CHAT_RUNNING', `会话「${title}」正在运行中，请先停止或等待完成`)
      }
      const run: RunState = { threadId, sessionId: null, live: null, abortRequested: false, agent: null, mockTimer: null, resolveRun: null }
      this.runState.set(threadId, run)
      try {
        await this.runMock(trimmed, run)
      } finally {
        this.cleanupRun(run)
      }
      return
    }
    if (thread === null) throw new ServiceError('E_CHAT_NO_THREAD', '无当前会话：先新建会话再发送消息')
    if (this.runState.has(thread.meta.id)) {
      throw new ServiceError('E_CHAT_RUNNING', `会话「${thread.meta.title}」正在运行中，请先停止或等待完成`)
    }
    const run: RunState = {
      threadId: thread.meta.id,
      sessionId: thread.sessionId,
      live: createChatProjection(),
      abortRequested: false,
      agent: null,
      mockTimer: null,
      resolveRun: null
    }
    this.runState.set(run.threadId, run)
    try {
      await this.runAgent(trimmed, connectorId, modelId, images ?? [], thread, run)
    } finally {
      this.cleanupRun(run)
    }
  }

  /** run 终态簿记：仅清理本 run 的占位（身份比对防误删同 id 后来者）、停定时器、收敛挂起的 MCP 销毁。 */
  private cleanupRun(run: RunState): void {
    if (this.runState.get(run.threadId) === run) this.runState.delete(run.threadId)
    this.stopMockTimer(run)
    this.maybeDisposePendingMcp()
  }

  /** 中止指定会话的在途 run（多会话并行：按 threadId 定向，只停目标）。无该 run 时为无害 no-op。 */
  abort(threadId: string): void {
    const run = this.runState.get(threadId)
    if (run === undefined) return
    run.abortRequested = true
    if (this.mode === 'mock') {
      // mock 合成流：停定时器 + 同步终态 + 收敛 send promise（resolveRun 兜底，杜绝永久 running）
      this.stopMockTimer(run)
      this.emit({ type: 'run-finished', status: 'aborted', outputText: '', errorMessage: null }, run)
      this.cleanupRun(run)
      run.resolveRun?.()
    } else {
      run.agent?.abort('user-cancelled')
    }
  }

  /** 壳退出时清理：逐 run 中止 + 停定时器（无悬挂句柄）；MCP 现值与挂起销毁队列全量 dispose（R6）。 */
  dispose(): void {
    for (const run of this.runState.values()) {
      this.stopMockTimer(run)
      if (run.agent !== null) run.agent.abort('shell-exiting')
    }
    this.runState.clear()
    if (this.mcp !== null) {
      const mcp = this.mcp
      this.mcp = null
      void mcp.dispose()
    }
    for (const m of this.pendingMcpDisposals.splice(0)) void m.dispose()
  }

  /* ----------------------------- 会话（thread）API ----------------------------- */

  /** 目标会话在跑则拒绝（归档/删除运行中会话）；其他会话并行 run 不受影响。 */
  private assertThreadIdle(threadId: string, op: string): void {
    if (this.runState.has(threadId)) {
      throw new ServiceError('E_CHAT_RUNNING', `会话运行中，禁止${op}（先中止或等待完成）`)
    }
  }

  async listThreads(): Promise<ChatThreadsListPayload> {
    if (this.mode === 'mock') {
      return { threads: [...this.mockThreads.values()], runningThreadIds: [...this.runState.keys()] }
    }
    const client = await this.gateway.ensure()
    const threads = (await client.listThreads()).map(metaOf)
    // 在途 run 归属单源透出（renderer 刷新/装载后恢复侧栏运行指示；事件流是权威推面）
    return { threads, runningThreadIds: [...this.runState.keys()] }
  }

  /** 新建会话（恒绑定本窗项目，gateway stamp）：运行中放行（并行 run 与新建会话无冲突）。 */
  async newThread(title?: string): Promise<ChatThreadMeta> {
    if (this.mode === 'mock') {
      const now = new Date().toISOString()
      const meta: ChatThreadMeta = {
        id: `mock-${randomUUID()}`,
        projectId: MOCK_PROJECT_ID,
        title: title ?? CHAT_THREAD_PLACEHOLDER_TITLE,
        createdAt: now,
        updatedAt: now
      }
      this.mockThreads.set(meta.id, meta)
      this.thread = { meta, sessionId: meta.id, history: [] }
      return meta
    }
    const client = await this.gateway.ensure()
    const dto = await client.createThread(title)
    const meta = metaOf(dto)
    this.thread = { meta, sessionId: dto.sessionId, history: [] }
    logger.info('chat thread created', { via: 'ipc-new', threadId: meta.id, projectId: meta.projectId, sessionId: dto.sessionId })
    return meta
  }

  /**
   * 切换会话：装载快照（SSOT）并投影为 renderer 消息；agent 在下次 send 时从该快照 restore。
   * run 进行中允许切换（threadId 分流 + run 自带归属，事件与快照不串台）；在途 run 继续跑。
   * 目标会话为在途 run 时（running=true）：messages 并入 main 活投影（run 期间累积的用户消息
   * 与 assistant 流式内容）——刷新/切会话后活内容完整恢复，后续事件由 renderer 以续流状态折叠。
   */
  async selectThread(threadId: string): Promise<ChatThreadPayload> {
    if (this.mode === 'mock') {
      const meta = this.mockMetaOf(threadId)
      this.thread = { meta, sessionId: meta.id, history: [] }
      const current = this.mockMetaOf(threadId)
      this.mockThreads.set(threadId, { ...current, updatedAt: new Date().toISOString() })
      // mock 无活投影（刷新恢复不回放前半段）；running 让 renderer 预建 run 容器，后续合成事件合法续流
      return { thread: this.mockThreads.get(threadId) ?? meta, messages: [], running: this.runState.has(threadId), lastError: null }
    }
    const client = await this.gateway.ensure()
    const detail = await client.getThread(threadId)
    const history = extractSnapshotMessages(detail.snapshot)
    const meta = metaOf(detail)
    this.thread = { meta, sessionId: detail.sessionId, history }
    this.histories.set(threadId, history)
    const run = this.runState.get(threadId)
    const messages = [...projectSnapshotMessages(history), ...(run !== undefined && run.live !== null ? run.live.messages : [])]
    // 上次 run 失败原因（快照 SSOT）：跨切会话/刷新恢复错误横幅（abort 非失败，不展示）
    return { thread: meta, messages, running: run !== undefined, lastError: snapshotLastError(detail.snapshot) }
  }

  /** 归档会话（软删标记）：仅目标会话运行中拒绝；main 不删快照（gateway PATCH archived）。 */
  async archiveThread(threadId: string): Promise<ChatThreadMeta> {
    this.assertThreadIdle(threadId, '归档会话')
    if (this.mode === 'mock') {
      const current = this.mockMetaOf(threadId)
      const archived = { ...current, updatedAt: new Date().toISOString() }
      this.mockThreads.set(threadId, archived)
      if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta: archived }
      return archived
    }
    const client = await this.gateway.ensure()
    const meta = metaOf(await client.archiveThread(threadId))
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta }
    return meta
  }

  async deleteThread(threadId: string): Promise<null> {
    this.assertThreadIdle(threadId, '删除会话')
    if (this.mode === 'mock') {
      this.mockThreads.delete(threadId)
    } else {
      const client = await this.gateway.ensure()
      await client.deleteThread(threadId)
    }
    this.histories.delete(threadId)
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = null
    return null
  }

  /* ----------------------------- mock 模式 ----------------------------- */

  /**
   * 事件出口（threadId 附加单点）：事件恒归属其 run（RunState 闭包捕获），renderer 按
   * threadId 分流舞台与侧栏运行态——多会话并行时两会话事件同流不同标，互不串台。
   */
  private emit(ev: ProjectedChatEvent, run: RunState): void {
    const full = { ...ev, threadId: run.threadId } as ChatEvent
    // 活投影同步累积（agent 模式 run 才有 live）：与 IPC 事件同一序列、同一状态机，理论不违约；
    // 违约 = main 自身 bug，停用 live 并留痕（renderer 侧守卫会报同一违约，不静默吞）
    const live = run.live
    let preparingEdge = true
    if (live !== null) {
      // tool-call-preparing 边沿抑制：delta 高频（每参数 chunk 一次），仅 live 状态机的
      // toolPreparing false→true 边沿发 IPC，重复 delta 静默丢弃（状态机置位幂等，UI 无感）
      preparingEdge = !(ev.type === 'tool-call-preparing' && live.toolPreparing)
      try {
        applyChatEvent(live, full)
      } catch (e) {
        logger.error('chat live projection diverged', e)
        run.live = null
      }
    }
    if (ev.type === 'tool-call-preparing' && !preparingEdge) return
    this.onEvent(full)
  }

  private stopMockTimer(run: RunState): void {
    if (run.mockTimer !== null) {
      clearInterval(run.mockTimer)
      run.mockTimer = null
    }
  }

  private runMock(text: string, run: RunState): Promise<void> {
    return new Promise((resolve) => {
      run.resolveRun = resolve
      this.emit({ type: 'run-started' }, run)
      // 合成剧本：流式文本 → echo 工具调用 → 工具结果 → 收尾文本（完成即 resolve，总时长有界）
      const chunks = [`收到：`, text, `。`, `我先用 echo 工具回显验证链路，`, `然后给出结论。`]
      let i = 0
      let toolPhase = false
      let tailPhase = false
      const toolCallId = `mock-call-${run.threadId}`
      run.mockTimer = setInterval(() => {
        if (run.abortRequested) {
          // abort() 已同步发终态并清理；此处停定时器 + resolve 兜底，send promise 必落
          this.stopMockTimer(run)
          resolve()
          return
        }
        if (!toolPhase) {
          const chunk = chunks[i]
          if (chunk === undefined) {
            toolPhase = true
            this.emit({ type: 'tool-call', toolCallId, toolName: 'echo', input: { text } }, run)
            return
          }
          i += 1
          this.emit({ type: 'text-delta', text: chunk }, run)
          return
        }
        if (!tailPhase) {
          tailPhase = true
          this.emit({ type: 'tool-result', toolCallId, output: { echoed: text }, isError: false }, run)
          return
        }
        this.stopMockTimer(run)
        if (run.abortRequested) {
          resolve()
          return
        }
        // 标题落定（mock 与 agent 同机制：占位标题 → 首条文本截断改名；仅完成路径，中止路径不落）
        this.settleMockThreadTitle(run.threadId, titleFromText(text))
        this.emit({ type: 'text-delta', text: `echo 完成，链路正常。` }, run)
        this.emit({ type: 'run-finished', status: 'completed', outputText: `echo 完成，链路正常。`, errorMessage: null }, run)
        resolve()
      }, MOCK_TICK_MS)
    })
  }

  /** mock 标题落定（与 agent settleThreadTitle 同机制：占位标题才改；更新内存会话 + 当前视图）。 */
  private settleMockThreadTitle(threadId: string, title: string): void {
    const meta = this.mockThreads.get(threadId)
    if (meta === undefined || meta.title !== CHAT_THREAD_PLACEHOLDER_TITLE) return
    const renamed = { ...meta, title, updatedAt: new Date().toISOString() }
    this.mockThreads.set(threadId, renamed)
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta: renamed }
  }

  /* ----------------------------- agent 扩展（MCP + skills） ----------------------------- */

  /** MCP 控制器懒建单点（配置文件损坏在此抛 E_CHAT_MCP_CONFIG）。 */
  private ensureMcp(): McpController {
    if (this.mcp === null) this.mcp = buildMcpController(this.projectPath, this.homeDir)
    return this.mcp
  }

  /** MCP 配置文件路径（layer 单点）。 */
  private configPathOf(layer: McpConfigLayer): string {
    return mcpConfigPath(layer, this.projectPath, this.homeDir)
  }

  /**
   * MCP 有效面（chat:mcp-servers）：agent 模式触发单飞连接收敛后返回（设置对话框展示连接结果与错误）；
   * mock 模式恒 []（P0 冒烟合成流不接扩展）。
   */
  async mcpServerViews(): Promise<McpServerView[]> {
    if (this.mode === 'mock') return []
    const mcp = this.ensureMcp()
    await mcp.ensureConnected()
    return mcp.statusViews()
  }

  /** skills 列表（chat:skills）：每调用重扫；坏技能隔离跳过（warn 留痕）。mock 模式恒 []。 */
  async skillViews(): Promise<SkillView[]> {
    if (this.mode === 'mock') return []
    const { entries, skipped } = this.skills.list()
    if (skipped.length > 0) {
      logger.warn('chat skills 部分条目解析失败被跳过', { skipped: skipped.map((s) => s.dir) })
    }
    return entries.map((e) => ({
      name: e.parsed.metadata.name,
      description: e.parsed.metadata.description,
      source: e.source
    }))
  }

  /** 读取某层 MCP 原始配置（设置对话框编辑数据源；坏条目丢弃不回显）。 */
  getMcpConfig(layer: McpConfigLayer): McpConfigPayload {
    return { servers: readLayerEntries(this.configPathOf(layer)) }
  }

  /** 保存某层 MCP server：名字校验 → SDK 条目校验（保存即挡，不写入后失败）→ 原子写盘 → 替换 MCP 控制器（运行中放行）。 */
  saveMcpServer(layer: McpConfigLayer, name: string, entry: McpServerEntryDto): null {
    assertValidServerName(name)
    // SDK 校验 SSOT 直通：条目必须被 parseMcpServerRegistration 接受才落盘（业务错误结构化映射）
    try {
      parseMcpServerRegistration(name, entry)
    } catch (e) {
      throw new ServiceError('E_CHAT_MCP_CONFIG', `MCP 条目不合法（${name}）: ${e instanceof Error ? e.message : String(e)}`)
    }
    const filePath = this.configPathOf(layer)
    const entries = readLayerEntries(filePath)
    entries[name] = entry
    writeLayerConfig(filePath, entries)
    logger.info('mcp server saved', { layer, name })
    this.rebuildAgent()
    return null
  }

  /** 删除某层 MCP server：不存在拒绝（结构化）→ 原子写盘 → 替换 MCP 控制器（运行中放行，旧控制器延迟销毁）。 */
  deleteMcpServer(layer: McpConfigLayer, name: string): null {
    const filePath = this.configPathOf(layer)
    const entries = readLayerEntries(filePath)
    if (!(name in entries)) throw new ServiceError('E_CHAT_MCP_NOT_FOUND', `该层不存在 MCP server: ${name}（${layer}）`)
    delete entries[name]
    writeLayerConfig(filePath, entries)
    logger.info('mcp server deleted', { layer, name })
    this.rebuildAgent()
    return null
  }

  /** 替换 MCP 控制器（chat:agent-reload；手工改配置文件后的生效入口）。运行中放行，旧控制器延迟销毁。 */
  reloadAgent(): null {
    this.rebuildAgent()
    return null
  }

  /**
   * MCP 控制器替换收敛点（配置 save·delete / agent-reload）：配置已即时写盘；
   * 旧控制器若被在途 run 的工具闭包引用（runState 非空）则挂 pendingMcpDisposals 延迟销毁——
   * 最后一个 run 终态（cleanupRun → maybeDisposePendingMcp）统一 dispose；空闲则立即销毁。
   * 下次 send 的 ensureMcp 以新配置重建；Agent 每 send 重建无需单独置空。
   * 历史 SSOT = gateway 快照（restore 每 run 重播种），替换零损失。
   */
  private rebuildAgent(): void {
    if (this.mcp === null) return
    const old = this.mcp
    this.mcp = null
    if (this.runState.size > 0) {
      this.pendingMcpDisposals.push(old)
      logger.info('mcp controller deferred dispose', { pending: this.pendingMcpDisposals.length })
    } else {
      void old.dispose()
    }
  }

  /** run 终态收敛点：无在途 run 时销毁全部挂起的旧 MCP 控制器（配置变更运行中放行的兜底半边）。 */
  private maybeDisposePendingMcp(): void {
    if (this.runState.size > 0 || this.pendingMcpDisposals.length === 0) return
    for (const m of this.pendingMcpDisposals.splice(0)) void m.dispose()
  }

  /* ----------------------------- 模型连接（connector CRUD；跨项目共享全局面） ----------------------------- */

  /** provider 目录投影（chat:providers:list；requestBody 等实现细节不进 IPC 面）。 */
  providerViews(): ProviderView[] {
    return PROVIDER_CATALOG.map((p) => ({
      id: p.id,
      label: p.label,
      defaultBaseUrl: p.defaultBaseUrl,
      models: p.models,
      defaultModelId: p.defaultModelId
    }))
  }

  /** connector 列表（chat:connectors:list；apiKey 恒掩码，明文不出主进程；models 有效集/enabled 供选择器消费）。 */
  connectorViews(): ConnectorView[] {
    const { connectors } = this.connectors.load()
    return connectors.map((c) => ({
      id: c.id,
      name: c.name,
      providerId: c.providerId,
      models: c.models,
      baseUrl: c.baseUrl,
      apiKeyMasked: maskApiKey(c.apiKey),
      enabled: c.enabled,
      createdAt: c.createdAt
    }))
  }

  /** 保存 connector（新建/更新判别于 id）：域校验 SSOT 在 connectors.ts → 原子写回。连接变更 per-send 生效，运行中放行。 */
  saveConnector(input: ConnectorSaveInput): null {
    const { connectors } = this.connectors.load()
    const existing = input.id !== undefined ? connectors.find((c) => c.id === input.id) : undefined
    if (input.id !== undefined && existing === undefined) {
      throw new ServiceError('E_CONNECTOR_NOT_FOUND', `连接不存在: ${input.id}`)
    }
    const record = buildConnectorRecord(input, existing, connectors)
    const next = existing !== undefined ? connectors.map((c) => (c.id === record.id ? record : c)) : [...connectors, record]
    this.connectors.save(next)
    logger.info('connector saved', { id: record.id, providerId: record.providerId, enabled: record.enabled, updated: existing !== undefined })
    return null
  }

  /** 删除 connector：不存在拒绝。连接变更 per-send 生效（选择器残值由 renderer 回落处理），运行中放行。 */
  deleteConnector(id: string): null {
    const { connectors } = this.connectors.load()
    if (!connectors.some((c) => c.id === id)) throw new ServiceError('E_CONNECTOR_NOT_FOUND', `连接不存在: ${id}`)
    this.connectors.save(connectors.filter((c) => c.id !== id))
    logger.info('connector deleted', { id })
    return null
  }

  /**
   * 测试连接（chat:connector:test；显式点击触发）：GET {baseUrl}/models 探测鉴权（零 token 成本，
   * redirect 禁跟随 + 10s 超时）。apiKey 留空且带 id = 用已存密钥（编辑表单未改钥场景）。
   * 只读探测：不互斥、不重建、不落盘。
   */
  async testConnector(input: ConnectorSaveInput): Promise<ConnectorTestResult> {
    let provider: ReturnType<typeof providerDescriptorOf>
    try {
      provider = providerDescriptorOf(input.providerId)
    } catch (e) {
      return { ok: false, detail: e instanceof ServiceError ? e.message : String(e) }
    }
    let apiKey = (input.apiKey ?? '').trim()
    if (apiKey === '') {
      if (input.id === undefined) return { ok: false, detail: '请先填写 apiKey 再测试' }
      const stored = this.connectors.load().connectors.find((c) => c.id === input.id)
      if (stored === undefined) return { ok: false, detail: '连接不存在，无法读取已存密钥' }
      apiKey = stored.apiKey
    }
    let url: string
    try {
      url = `${resolveConnectorBaseUrl(input.baseUrl, provider, { optional: false }).replace(/\/+$/, '')}/models`
    } catch (e) {
      return { ok: false, detail: e instanceof ServiceError ? e.message : String(e) }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      // 出站纪律：禁自动跟随重定向；URL 来自用户 connector 配置（与运行时同信任级，非任意出站）
      const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: controller.signal, redirect: 'error' })
      if (res.ok) return { ok: true, detail: `连接成功（HTTP ${res.status}）` }
      if (res.status === 401 || res.status === 403) return { ok: false, detail: `鉴权失败（HTTP ${res.status}）：请检查 apiKey` }
      if (res.status === 404) return { ok: false, detail: '端点未提供 /models 探测接口（HTTP 404）——端点可达，可在真实对话中验证' }
      const body = (await res.text()).slice(0, 200)
      return { ok: false, detail: `HTTP ${res.status}${body !== '' ? `: ${body}` : ''}` }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, detail: msg.toLowerCase().includes('abort') ? '探测超时（10s）' : `网络错误: ${msg}` }
    } finally {
      clearTimeout(timer)
    }
  }

  /* ----------------------------- agent 模式 ----------------------------- */

  /**
   * 构造 Agent（每次 send 重建——连接参数 per-send 解析，发送时生效）：指定 connector 不存在/
   * 停用抛 E_CHAT_NO_CONNECTOR、MCP 配置损坏抛 E_CHAT_MCP_CONFIG（业务错误 → renderer 结构化提示）。
   * 重建零损失：Agent 构造廉价、MCP 控制器独立复用（ensureMcp 单飞）、历史 SSOT 是 gateway 快照
   * （restore 每 run 重播种）。工具面 = gateway 聚合工具 + MCP server 工具（`<server>__<tool>`）
   * + load_skill；hooks.beforeRun 每轮重扫 skills 根目录注入 `<available_skills>` 索引（技能改动下一轮生效）。
   * session 归属与 projectId 注入按调用时的当前会话解析（构造时不绑定——会话可切换）。
   */
  private async ensureAgent(client: GatewayClient, connector: ConnectorRecord, modelId: string, run: RunState): Promise<Agent> {
    const provider = providerDescriptorOf(connector.providerId)
    const baseUrl = resolveConnectorBaseUrl(connector.baseUrl, provider, { optional: false })
    const mcp = this.ensureMcp()
    await mcp.ensureConnected()
    const mcpTools: AgentTool[] = mcp.getTools()
    // Agent 友好配置（providerId/modelId/...）内部即 createGateway(providerConfigs).createAgentModel；
    // 此处以高级形态等价构建，唯一差异是 providerConfig 注入 scoped fetch（厂商请求体扩展，如 reasoning_split）。
    const model = Llms.createGateway({
      providerConfigs: [
        {
          providerId: provider.providerId,
          apiKey: connector.apiKey,
          baseUrl,
          ...(provider.requestBody !== undefined
            ? { fetch: createProviderFetch(baseUrl, provider.requestBody) }
            : {})
        }
      ]
    }).createAgentModel({ providerId: provider.providerId, modelId })
    const created = new Agent({
      model,
      tools: [...buildGatewayTools((name, args) =>
        // session 归属 = 本 run 的会话（per-run 闭包捕获；切会话不影响在途工具记账）
        client.callTool(name, args, run.sessionId)
      ), ...mcpTools, this.skills.buildLoadSkillTool()],
      hooks: {
        // run 生命周期级注入：每轮重扫 skills 根目录（无技能返回 undefined 不注入 hook context 消息）
        beforeRun: () => this.skills.beforeRunHook()
      },
      systemPrompt: [
        '你是 anfogame 壳内的游戏生成 agent，在「当前会话绑定的项目」上工作（gateway 配套已绑定该项目，无需提供项目 id）。',
        '工具面：',
        '- editor_start 启动该项目 headless 编辑器（godot-ai ops 后端）；editor_call 发插件命令（snake_case，契约见上游 docs/TOOLS.md：create_script/patch_script/write_file/create_scene/save_scene/ensure_action/bind_event/set_project_setting/run_project/stop_project/run_tests 等）；editor_status 查看护态；editor_stop 停止；editor_docs 按需读 godot-ai 命令清单与用法（topic=tools 全量 / tool-surface 命令名映射 / testing / animation-recipes / shader，首次 editor_call 前建议读 topic=tools）。',
        '- test_run 在该项目上自证测试通过（passed>0 且 failed=0；判定含退出码与 TESTS 摘要行）。',
        '- sand3d_run 用 sand3d（Python 程序→bpy）生成 3D 资产：传 program（完整源码，须定义 def build(): 返回 s3d 根对象；与 programPath 二选一）→ GLB 落 assets/3d/ + 预览 PNG；之后经 editor_call 触发 filesystem scan/reimport 导入 Godot。sand3d_docs 按需读 sand3d 词汇表（api）/组装规则（guidelines）/技巧篇目（guides）。',
        '- MCP server 工具以「服务器名__工具名」命名（如 fetch__fetch），语义见各自 description；调用失败以结构化错误结果回传，可据此自纠。',
        '- 每轮对话开头的 <available_skills> 是可用技能索引；需要遵循某技能的完整规范时，先调用 load_skill（name=技能名）加载全文再执行。',
        '生成游戏时分阶段产出：可运行 → 可玩 → 测试通过；路径操作严格限定在项目目录内（项目内文件一律 res:// 相径）。',
        '当前会话的全部工具调用会记账到 gateway 审计（session 归属当前 chat 会话）。'
      ].join('\n')
    })
    created.subscribe((ev) => {
      // SDK abort() 在其 abortController 创建前是静默 no-op（0.2.2 实测：execute 异步初始化窗口）。
      // run-started 等事件必在 controller 创建后发出——此处补刀保证 send 早期的 abort 落地（幂等）。
      if (run.abortRequested) run.agent?.abort('user-cancelled')
      let projected: ProjectedChatEvent | null
      try {
        projected = projectAgentEvent(ev)
      } catch (e) {
        // SDK 协议违约（如 tool-result part 缺失）：结构化上报而不是静默吞掉
        logger.error('agent event projection failed', e)
        this.emit({ type: 'run-finished', status: 'error', outputText: '', errorMessage: String(e) }, run)
        return
      }
      if (projected !== null) this.emit(projected, run)
    })
    // 登记本 run 实例引用（abort 补刀与 dispose 单点；per-run，无跨 run 复用）
    run.agent = created
    return created
  }

  private async runAgent(
    text: string,
    connectorId: string,
    modelId: string,
    images: readonly ChatSendImage[],
    thread: ThreadState,
    run: RunState
  ): Promise<void> {
    // 连接+模型解析前置（本地、廉价，先于 gateway ensure）：所选连接/模型不可用 → 结构化拒绝，不 spawn sidecar
    const { connector, modelId: resolvedModelId } = pickSendConnector(this.connectors.load().connectors, connectorId, modelId)
    // 图片归一化同属本地廉价前置（读盘 + 嗅探 + 限额；fail-fast 先于 sidecar/agent 装配）
    const { parts: imageParts, names: imageNames } = await normalizeSendImages(images, { readFile: (p) => readFile(p) })
    // 活投影的用户图片 part（构造侧恒 dataUrl string + 白名单 MIME；形态异常 = 构造侧 bug，fail-fast）
    const imageProj: ChatImagePart[] = imageParts.map((p, i) => {
      if (typeof p.image !== 'string') throw new Error('image part 形态异常：image 非 dataUrl string')
      const name = imageNames[i]
      return {
        type: 'image' as const,
        dataUrl: p.image,
        mediaType: coerceImageMime(p.mediaType) ?? 'image/png',
        ...(name !== undefined ? { name } : {})
      }
    })
    const client = await this.gateway.ensure()
    const agent = await this.ensureAgent(client, connector, resolvedModelId, run)
    // 消息历史 SSOT = 快照：每次 run 前从会话历史播种（幂等——继续同一会话时即当前状态）
    agent.restore(thread.history)
    const runThreadId = run.threadId
    // 在途 run 上下文（RunState，send 已占位）：事件 threadId 与工具 session 归属锚定本 run
    // （run 中允许切会话/并行他会话）。live 活投影与 renderer 共享同一折叠状态机，由 emit
    // 单点累积（run-started 及后续事件经 subscribe → emit 折叠；手动 apply run-started 会双发
    // 违约）；用户消息不经事件流，在此手动 append（与 renderer 发送路径同语义同序：user 消息
    // 在前、assistant 容器在后）
    if (run.live !== null) appendUserMessage(run.live, text, imageProj)
    let resultStatus: ChatRunStatus
    let outputText = ''
    let errorMessage: string | null = null
    try {
      // 用户消息构造（AgentRunInput 支持完整 AgentMessage，调用方自构 id/createdAt）：
      // 图片统一 dataUrl 形态（images.ts 归一化产物；快照序列化安全）；附件名进 metadata.imageNames
      // （自由字段，快照投影回显对齐用；宿主注入消息已有 metadata 先例）
      const userMessage: AgentMessage = {
        id: randomUUID(),
        role: 'user',
        createdAt: Date.now(),
        content: [...(text !== '' ? [{ type: 'text' as const, text }] : []), ...imageParts],
        ...(imageNames.length > 0 ? { metadata: { imageNames } } : {})
      }
      const result = await agent.run(userMessage)
      resultStatus = mapRunStatus(result.status)
      outputText = result.outputText
      errorMessage = result.error?.message ?? null
    } catch (e) {
      // abort 路径：SDK 以异常中断 run；按 abortRequested 区分中止与真错误
      if (run.abortRequested) {
        resultStatus = 'aborted'
      } else {
        resultStatus = 'error'
        errorMessage = e instanceof Error ? e.message : String(e)
        logger.error('agent run failed', e)
      }
    }
    // 快照持久化（全量覆盖，自收敛）：失败不吞（日志留痕），不改变 run 终态
    await this.persistSnapshot(client, runThreadId, agent)
    // 标题落定（main 单点，全部终态路径执行——重启/切窗/关窗免疫）；失败同样不影响 run 终态
    await this.settleThreadTitle(client, thread, runThreadId)
    this.emit({ type: 'run-finished', status: resultStatus, outputText, errorMessage }, run)
  }

  /**
   * 标题落定（main 单点）：会话仍是占位标题且快照含首条「真实用户」文本（宿主注入的
   * <hook_context> 等消息跳过）→ 按首条文本截断改名（gateway PATCH）。此前 renderer 在
   * run-finished 后用瞬态状态改名的机制在任何生命周期断档（重启/热重载/切窗/首条消息
   * 发送失败后重试）下都会永久丢标题，故收敛到 run 终态单点。失败仅留痕（与 persistSnapshot
   * 同风格），不改 run 终态；renderer 在 run-finished 后重拉会话列表自然收敛显示。
   */
  private async settleThreadTitle(client: GatewayClient, runThread: ThreadState, threadId: string): Promise<void> {
    if (runThread.meta.title !== CHAT_THREAD_PLACEHOLDER_TITLE) return
    const firstUserText = firstUserTextFromHistory(this.histories.get(threadId) ?? [])
    if (firstUserText === null) return
    try {
      const meta = metaOf(await client.renameThread(threadId, titleFromText(firstUserText)))
      if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta }
    } catch (e) {
      logger.warn('chat thread title settle failed', { threadId, error: e instanceof Error ? e.message : String(e) })
    }
  }

  /** 快照持久化（per-run agent 引用；全量覆盖，自收敛）。 */
  private async persistSnapshot(client: GatewayClient, threadId: string, agent: Agent): Promise<void> {
    try {
      const snap: unknown = agent.snapshot()
      const history = extractSnapshotMessages(snap)
      this.histories.set(threadId, history)
      if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, history }
      await client.saveThreadSnapshot(threadId, snap)
    } catch (e) {
      logger.error('chat snapshot persist failed', { threadId, error: e instanceof Error ? e.message : String(e) })
    }
  }
}
