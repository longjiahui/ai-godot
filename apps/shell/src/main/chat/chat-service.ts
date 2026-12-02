/**
 * ChatService：壳内 chat agent 的主进程编排（M3）。
 *
 * - agent 模式：Cline SDK 轻量 Agent（providerId=openai-compatible + MiniMax CN 端点与模型写死），
 *   工具面 = gateway 聚合工具（经 GatewayClient HTTP 出站，结构化错误回传模型）
 *   + MCP server 工具（两层配置合并，`<server>__<tool>` 命名，per-server 连接隔离）
 *   + load_skill（skills 三根目录发现，beforeRun 每轮注入索引；见 mcp-config/mcp-controller/skills-controller）；
 *   gateway 是项目配套（boot 绑定本窗项目），工具面无 projectId 入参、作用域由 gateway 承担。
 *   配置惰性构造（首次 send 时），缺 ANFOGAME_CHAT_API_KEY 抛 E_CHAT_NOT_CONFIGURED、
 *   MCP 配置文件损坏抛 E_CHAT_MCP_CONFIG（fail-fast，不阻塞壳其余功能）。
 *   gateway sidecar 同样惰性 ensure（每 workspace 实例独立 spawn，端口由壳分配）。
 * - mock 模式：显式 ANFOGAME_CHAT_MODE=mock 进入（P0 冒烟专用，合成 ChatEvent 流验证 IPC 全链），
 *   绝不作为配置缺失时的静默兜底；thread API 走内存假会话（不触碰 gateway）。
 * - run 单飞：running 时 send 与 thread 写操作拒绝 E_CHAT_RUNNING；一切 run 有终态。
 * - 会话恒项目绑定（创建时必传 projectId）；持久化 SSOT = gateway SQLite（AgentRuntimeStateSnapshot
 *   全量 JSON，run 终态整体覆盖，自收敛）；agent.restore() 从快照播种，渲染投影由 snapshot.ts 派生。
 */

import os from 'node:os'
import { Agent, createTool, parseMcpServerRegistration, type AgentTool } from '@cline/sdk'
import type { AgentMessage } from '@cline/agents'
import type { ChatThreadMetaDto } from '@anfogame/gateway/api'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type {
  ChatEvent,
  ChatRunStatus,
  ChatThreadMeta,
  ChatThreadPayload,
  McpConfigLayer,
  McpConfigPayload,
  McpServerEntryDto,
  McpServerView,
  ProjectedChatEvent,
  SkillView
} from '../../shared/ipc'
import { projectAgentEvent, mapRunStatus } from './events'
import { buildGatewayTools } from './gateway-tools'
import { extractSnapshotMessages, projectSnapshotMessages } from './snapshot'
import { assertValidServerName, mcpConfigPath, readLayerEntries, writeLayerConfig } from './mcp-config'
import { buildMcpController, type McpController } from './mcp-controller'
import { SkillsController, skillsRoots } from './skills-controller'
import type { GatewayClient } from '../gateway/client'
import type { GatewayManager } from '../gateway/manager'

export type ChatMode = 'mock' | 'agent'

/** ChatService 构造依赖：gateway sidecar 生命周期 + boot 绑定项目路径（MCP 项目层配置与项目级 skills 根锚点）。 */
export interface ChatServiceDeps {
  gateway: GatewayManager
  projectPath: string
}

/** MiniMax M3 接入（写死，先跑通；多模型抽象后续按需再加）。CN 端点 OpenAI 兼容面。 */
const MINIMAX_BASE_URL = 'https://api.minimax.cn/v1'
const MINIMAX_MODEL = 'MiniMax-M3'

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

/** mock 模式合成流的节奏常量（总时长有界，杜绝永久 running）。 */
const MOCK_TICK_MS = 24

/** agent 模式当前会话状态：元数据 + gateway session id（记账归属）+ 最近快照消息缓存。 */
interface ThreadState {
  meta: ChatThreadMeta
  sessionId: string
  history: readonly AgentMessage[]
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
  private agent: Agent | null = null
  /** MCP 控制器（agent 生命周期级；懒建，配置读取时抛 E_CHAT_MCP_CONFIG） */
  private mcp: McpController | null = null
  /** skills 控制器（run 生命周期级：每轮重扫，构造期绑定根目录） */
  private readonly skills: SkillsController
  private readonly homeDir = os.homedir()
  private running = false
  private abortRequested = false
  private mockTimer: ReturnType<typeof setInterval> | null = null
  /** agent 模式当前会话；null = 首次 send 时自动建 */
  private thread: ThreadState | null = null
  /** 各会话最近快照消息缓存（selectThread 装载 / run 终态更新） */
  private readonly histories = new Map<string, readonly AgentMessage[]>()
  /** mock 模式内存假会话（与 agent 模式同契约的 renderer 面，不触碰 gateway） */
  private mockThread: ChatThreadMeta

  constructor(deps: ChatServiceDeps, onEvent: (ev: ChatEvent) => void) {
    this.mode = resolveMode()
    this.gateway = deps.gateway
    this.projectPath = deps.projectPath
    this.onEvent = onEvent
    this.skills = new SkillsController(skillsRoots(this.projectPath, this.homeDir))
    const now = new Date().toISOString()
    this.mockThread = { id: MOCK_THREAD_ID, projectId: MOCK_PROJECT_ID, title: '新会话', createdAt: now, updatedAt: now }
    logger.info('chat service ready', { mode: this.mode, projectPath: this.projectPath })
  }

  get isRunning(): boolean {
    return this.running
  }

  /** 发送一条用户消息并驱动一次 run；终态经 onEvent(run-finished) 通知。 */
  async send(text: string): Promise<void> {
    const trimmed = text.trim()
    if (trimmed.length === 0) throw new ServiceError('E_CHAT_EMPTY', '消息为空')
    if (this.running) throw new ServiceError('E_CHAT_RUNNING', '当前 run 进行中，请先中止或等待完成')
    this.running = true
    this.abortRequested = false
    try {
      if (this.mode === 'mock') await this.runMock(trimmed)
      else await this.runAgent(trimmed)
    } finally {
      this.running = false
      this.stopMockTimer()
    }
  }

  /** 中止当前 run（P0-vue-3：onCancel → IPC → abort() 传播）。无进行中 run 时为无害 no-op。 */
  abort(): void {
    if (!this.running) return
    this.abortRequested = true
    if (this.mode === 'mock') {
      this.stopMockTimer()
      this.emit({ type: 'run-finished', status: 'aborted', outputText: '', errorMessage: null })
    } else {
      this.agent?.abort('user-cancelled')
    }
  }

  /** 壳退出时清理；mock 定时器兜底不留悬挂句柄；MCP manager dispose 终止其 spawn 的 stdio 子进程（R6）。 */
  dispose(): void {
    this.stopMockTimer()
    if (this.agent !== null) {
      this.agent.abort('shell-exiting')
      this.agent = null
    }
    if (this.mcp !== null) {
      const mcp = this.mcp
      this.mcp = null
      void mcp.dispose()
    }
  }

  /* ----------------------------- 会话（thread）API ----------------------------- */

  private assertNotRunning(op: string): void {
    if (this.running) throw new ServiceError('E_CHAT_RUNNING', `run 进行中，禁止 ${op}（先中止或等待完成）`)
  }

  async listThreads(): Promise<ChatThreadMeta[]> {
    if (this.mode === 'mock') return [this.mockThread]
    const client = await this.gateway.ensure()
    return (await client.listThreads()).map(metaOf)
  }

  /** 新建会话（恒绑定本窗项目，gateway stamp）：agent 模式经 gateway 落库并设为当前会话。 */
  async newThread(title?: string): Promise<ChatThreadMeta> {
    this.assertNotRunning('新建会话')
    if (this.mode === 'mock') {
      this.mockThread = { ...this.mockThread, title: title ?? '新会话', updatedAt: new Date().toISOString() }
      return this.mockThread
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
   */
  async selectThread(threadId: string): Promise<ChatThreadPayload> {
    if (this.mode === 'mock') {
      this.mockThread = { ...this.mockThread, updatedAt: new Date().toISOString() }
      return { thread: this.mockThread, messages: [] }
    }
    const client = await this.gateway.ensure()
    const detail = await client.getThread(threadId)
    const history = extractSnapshotMessages(detail.snapshot)
    const meta = metaOf(detail)
    this.thread = { meta, sessionId: detail.sessionId, history }
    this.histories.set(threadId, history)
    return { thread: meta, messages: projectSnapshotMessages(history) }
  }

  async renameThread(threadId: string, title: string): Promise<ChatThreadMeta> {
    this.assertNotRunning('重命名会话')
    if (this.mode === 'mock') {
      this.mockThread = { ...this.mockThread, title, updatedAt: new Date().toISOString() }
      return this.mockThread
    }
    const client = await this.gateway.ensure()
    const meta = metaOf(await client.renameThread(threadId, title))
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta }
    return meta
  }

  /** 归档会话（软删标记）：运行中拒绝；main 不删快照（gateway PATCH archived）。 */
  async archiveThread(threadId: string): Promise<ChatThreadMeta> {
    this.assertNotRunning('归档会话')
    if (this.mode === 'mock') {
      this.mockThread = { ...this.mockThread, updatedAt: new Date().toISOString() }
      return this.mockThread
    }
    const client = await this.gateway.ensure()
    const meta = metaOf(await client.archiveThread(threadId))
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, meta }
    return meta
  }

  async deleteThread(threadId: string): Promise<null> {
    this.assertNotRunning('删除会话')
    if (this.mode !== 'mock') {
      const client = await this.gateway.ensure()
      await client.deleteThread(threadId)
    }
    this.histories.delete(threadId)
    if (this.thread !== null && this.thread.meta.id === threadId) this.thread = null
    return null
  }

  /* ----------------------------- mock 模式 ----------------------------- */

  /** 当前会话 id（threadId 附加单点）；mock/未建会话回落 mock-thread。 */
  private currentThreadId(): string {
    return this.thread?.meta.id ?? MOCK_THREAD_ID
  }

  /**
   * 在途 run 上下文：run 期间事件归属（threadId）与工具 session 归属的锚点——
   * run 进行中允许切换会话（threadId 分流保证事件不串台、快照按 run 自身落盘），
   * 切换只改 this.thread 视图，不影响在途 run。
   */
  private runState: { threadId: string; sessionId: string } | null = null

  /** 事件出口（threadId 附加单点）：run 期间恒归属在途 run，renderer 按 threadId 分流舞台与侧栏运行态。 */
  private emit(ev: ProjectedChatEvent): void {
    const threadId = this.runState?.threadId ?? this.currentThreadId()
    this.onEvent({ ...ev, threadId } as ChatEvent)
  }

  private stopMockTimer(): void {
    if (this.mockTimer !== null) {
      clearInterval(this.mockTimer)
      this.mockTimer = null
    }
  }

  private runMock(text: string): Promise<void> {
    return new Promise((resolve) => {
      this.emit({ type: 'run-started' })
      // 合成剧本：流式文本 → echo 工具调用 → 工具结果 → 收尾文本（完成即 resolve，总时长有界）
      const chunks = [`收到：`, text, `。`, `我先用 echo 工具回显验证链路，`, `然后给出结论。`]
      let i = 0
      let toolPhase = false
      let tailPhase = false
      this.mockTimer = setInterval(() => {
        if (this.abortRequested) {
          resolve()
          return
        }
        if (!toolPhase) {
          const chunk = chunks[i]
          if (chunk === undefined) {
            toolPhase = true
            this.emit({ type: 'tool-call', toolCallId: 'mock-call-1', toolName: 'echo', input: { text } })
            return
          }
          i += 1
          this.emit({ type: 'text-delta', text: chunk })
          return
        }
        if (!tailPhase) {
          tailPhase = true
          this.emit({ type: 'tool-result', toolCallId: 'mock-call-1', output: { echoed: text }, isError: false })
          return
        }
        this.stopMockTimer()
        if (this.abortRequested) {
          resolve()
          return
        }
        this.emit({ type: 'text-delta', text: `echo 完成，链路正常。` })
        this.emit({ type: 'run-finished', status: 'completed', outputText: `echo 完成，链路正常。`, errorMessage: null })
        resolve()
      }, MOCK_TICK_MS)
    })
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

  /** 保存某层 MCP server：名字校验 → SDK 条目校验（保存即挡，不写入后失败）→ 原子写回 → 重建 agent。 */
  saveMcpServer(layer: McpConfigLayer, name: string, entry: McpServerEntryDto): null {
    this.assertNotRunning('保存 MCP server')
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

  /** 删除某层 MCP server：不存在拒绝（结构化）→ 原子写回 → 重建 agent。 */
  deleteMcpServer(layer: McpConfigLayer, name: string): null {
    this.assertNotRunning('删除 MCP server')
    const filePath = this.configPathOf(layer)
    const entries = readLayerEntries(filePath)
    if (!(name in entries)) throw new ServiceError('E_CHAT_MCP_NOT_FOUND', `该层不存在 MCP server: ${name}（${layer}）`)
    delete entries[name]
    writeLayerConfig(filePath, entries)
    logger.info('mcp server deleted', { layer, name })
    this.rebuildAgent()
    return null
  }

  /** 丢弃当前 agent 与 MCP 连接（chat:agent-reload；手工改配置文件后的生效入口）。 */
  reloadAgent(): null {
    this.assertNotRunning('重载 agent')
    this.rebuildAgent()
    return null
  }

  /** 重建收敛点：仅空闲态可进入（assertNotRunning 已挡）；历史 SSOT 是 gateway 快照（restore 每 run 重播种），重建零损失。 */
  private rebuildAgent(): void {
    this.agent = null
    if (this.mcp !== null) {
      const mcp = this.mcp
      this.mcp = null
      void mcp.dispose()
    }
  }

  /* ----------------------------- agent 模式 ----------------------------- */

  /**
   * 惰性构造 Agent：缺 API key 抛 E_CHAT_NOT_CONFIGURED、MCP 配置损坏抛 E_CHAT_MCP_CONFIG
   * （业务错误 → renderer 结构化提示），不在壳启动期阻塞非 chat 功能。
   * 工具面 = gateway 聚合工具 + MCP server 工具（`<server>__<tool>`）+ load_skill；
   * hooks.beforeRun 每轮重扫 skills 根目录注入 `<available_skills>` 索引（技能改动下一轮生效）。
   * session 归属与 projectId 注入按调用时的当前会话解析（构造时不绑定——会话可切换）。
   */
  private async ensureAgent(client: GatewayClient): Promise<Agent> {
    if (this.agent !== null) return this.agent
    const apiKey = envOr('ANFOGAME_CHAT_API_KEY', '')
    if (apiKey === '') {
      throw new ServiceError(
        'E_CHAT_NOT_CONFIGURED',
        `chat 未配置：需要 ANFOGAME_CHAT_API_KEY（模型 ${MINIMAX_MODEL} @ ${MINIMAX_BASE_URL}，写死）`
      )
    }
    const mcp = this.ensureMcp()
    await mcp.ensureConnected()
    const mcpTools: AgentTool[] = mcp.getTools()
    const created = new Agent({
      providerId: 'openai-compatible',
      modelId: MINIMAX_MODEL,
      apiKey,
      baseUrl: MINIMAX_BASE_URL,
      tools: [...buildGatewayTools((name, args) =>
        // run 进行中：session 归属锚定在途 run（切会话不影响在途工具记账）
        client.callTool(name, args, this.runState?.sessionId ?? this.thread?.sessionId ?? null)
      ), ...mcpTools, this.skills.buildLoadSkillTool()],
      hooks: {
        // run 生命周期级注入：每轮重扫 skills 根目录（无技能返回 undefined 不注入 hook context 消息）
        beforeRun: () => this.skills.beforeRunHook()
      },
      systemPrompt: [
        '你是 anfogame 壳内的游戏生成 agent，在「当前会话绑定的项目」上工作（gateway 配套已绑定该项目，无需提供项目 id）。',
        '工具面：',
        '- editor_start 启动该项目 headless 编辑器（godot-ai ops 后端）；editor_call 发插件命令（snake_case，契约见上游 docs/TOOLS.md：create_script/patch_script/write_file/create_scene/save_scene/ensure_action/bind_event/set_project_setting/run_project/stop_project/run_tests 等）；editor_status 查看护态；editor_stop 停止。',
        '- test_run 在该项目上自证测试通过（passed>0 且 failed=0；判定含退出码与 TESTS 摘要行）。',
        '- MCP server 工具以「服务器名__工具名」命名（如 fetch__fetch），语义见各自 description；调用失败以结构化错误结果回传，可据此自纠。',
        '- 每轮对话开头的 <available_skills> 是可用技能索引；需要遵循某技能的完整规范时，先调用 load_skill（name=技能名）加载全文再执行。',
        '生成游戏时分阶段产出：可运行 → 可玩 → 测试通过；路径操作严格限定在项目目录内（项目内文件一律 res:// 相径）。',
        '当前会话的全部工具调用会记账到 gateway 审计（session 归属当前 chat 会话）。'
      ].join('\n')
    })
    created.subscribe((ev) => {
      // SDK abort() 在其 abortController 创建前是静默 no-op（0.2.2 实测：execute 异步初始化窗口）。
      // run-started 等事件必在 controller 创建后发出——此处补刀保证 send 早期的 abort 落地（幂等）。
      if (this.abortRequested) this.agent?.abort('user-cancelled')
      let projected: ProjectedChatEvent | null
      try {
        projected = projectAgentEvent(ev)
      } catch (e) {
        // SDK 协议违约（如 tool-result part 缺失）：结构化上报而不是静默吞掉
        logger.error('agent event projection failed', e)
        this.emit({ type: 'run-finished', status: 'error', outputText: '', errorMessage: String(e) })
        return
      }
      if (projected !== null) this.emit(projected)
    })
    this.agent = created
    return created
  }

  private async runAgent(text: string): Promise<void> {
    const client = await this.gateway.ensure()
    // 会话必须已建（renderer 在首条消息前经 chatThreadsNew(projectId) 转正 draft）：
    // 无线程即协议违约，fail-fast 不静默自动建（自动建无法归属项目，会破坏恒绑定不变式）
    if (this.thread === null) throw new ServiceError('E_CHAT_NO_THREAD', '无当前会话：先新建会话再发送消息')
    const thread = this.thread
    const agent = await this.ensureAgent(client)
    // 消息历史 SSOT = 快照：每次 run 前从会话历史播种（幂等——继续同一会话时即当前状态）
    agent.restore(thread.history)
    const runThreadId = thread.meta.id
    // 在途 run 上下文：事件 threadId 与工具 session 归属锚定本 run（run 中允许切会话）
    this.runState = { threadId: thread.meta.id, sessionId: thread.sessionId }
    let resultStatus: ChatRunStatus
    let outputText = ''
    let errorMessage: string | null = null
    try {
      const result = await agent.run(text)
      resultStatus = mapRunStatus(result.status)
      outputText = result.outputText
      errorMessage = result.error?.message ?? null
    } catch (e) {
      // abort 路径：SDK 以异常中断 run；按 abortRequested 区分中止与真错误
      if (this.abortRequested) {
        resultStatus = 'aborted'
      } else {
        resultStatus = 'error'
        errorMessage = e instanceof Error ? e.message : String(e)
        logger.error('agent run failed', e)
      }
    }
    // 快照持久化（全量覆盖，自收敛）：失败不吞（日志留痕），不改变 run 终态
    await this.persistSnapshot(client, runThreadId)
    this.emit({ type: 'run-finished', status: resultStatus, outputText, errorMessage })
    this.runState = null
  }

  private async persistSnapshot(client: GatewayClient, threadId: string): Promise<void> {
    if (this.agent === null) return
    try {
      const snap: unknown = this.agent.snapshot()
      const history = extractSnapshotMessages(snap)
      this.histories.set(threadId, history)
      if (this.thread !== null && this.thread.meta.id === threadId) this.thread = { ...this.thread, history }
      await client.saveThreadSnapshot(threadId, snap)
    } catch (e) {
      logger.error('chat snapshot persist failed', { threadId, error: e instanceof Error ? e.message : String(e) })
    }
  }
}
