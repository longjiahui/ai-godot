/**
 * IPC 通道名与载荷类型：main / preload / renderer 三端共享的唯一契约（SSOT）。
 * 本文件必须保持零运行时依赖（不得 import electron），以便三端直接引用。
 */

export const IPC = {
  /** invoke：启动 Godot（官方 demo 或指定项目）并收编其窗口；载荷可选 {projectId} */
  embed: 'shell:embed',
  /** invoke：解除收编并停止 Godot 进程 */
  release: 'shell:release',
  /** send：renderer → main，跟随 div 的矩形上报流（streamId+seq 单调，latest-wins，见 StageRectReport） */
  stageRect: 'shell:stage-rect',
  /** send：main → renderer，生命周期事件流 */
  events: 'shell:events',
  /** invoke：renderer → main，发送一条用户消息并启动 agent run */
  chatSend: 'chat:send',
  /** invoke：renderer → main，中止当前 run */
  chatAbort: 'chat:abort',
  /** send：main → renderer，chat 事件流（ChatEvent） */
  chatEvents: 'chat:events',
  /** invoke：列出 chat 会话（thread）元数据（不含消息）；载荷可选 {projectId} 按项目过滤 */
  chatThreadsList: 'chat:threads:list',
  /** invoke：新建 chat 会话；载荷 {projectId, title?}（恒项目绑定） */
  chatThreadsNew: 'chat:threads:new',
  /** invoke：归档 chat 会话（软删标记）；载荷 {threadId} */
  chatThreadsArchive: 'chat:threads:archive',
  /** invoke：切换到指定会话；载荷 {threadId}；返回会话元数据 + 快照投影消息 */
  chatThreadsSelect: 'chat:threads:select',
  /** invoke：重命名会话；载荷 {threadId, title} */
  chatThreadsRename: 'chat:threads:rename',
  /** invoke：删除会话；载荷 {threadId} */
  chatThreadsDelete: 'chat:threads:delete',
  /** invoke：列出 gateway 注册的活跃项目 */
  projectList: 'project:list',
  /** invoke：设置全局选中项目（null = 清除）；main 推送 gateway 并返回生效选中 */
  projectSelect: 'project:select',
  /** invoke：三模式创建项目（template/empty/register，判别载荷） */
  projectCreate: 'project:create',
  /** invoke：更新项目（name/description；path 恒不可改）；载荷 {projectId, name?, description?(null=清空)} */
  projectUpdate: 'project:update',
  /** invoke：归档项目（软删标记，不级联）；载荷 {projectId} */
  projectArchive: 'project:archive',
  /** invoke：登记预检（只读）；载荷 {dir} */
  projectRegisterPrecheck: 'project:register-precheck',
  /** invoke：跑项目 headless 测试；载荷 {projectId} */
  projectTestRun: 'project:test-run',
  /** invoke：原生目录选择（Electron showOpenDialog openDirectory+createDirectory）；返回绝对路径或 null */
  dialogPickDirectory: 'dialog:pick-directory'
} as const

/** 占位 div 矩形（renderer 内容区坐标，CSS px == DIP，zoomFactor 恒为 1）。 */
export interface StageRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * 矩形上报流消息（renderer → main）。
 * - streamId：一次渲染进程生命周期内恒定（模块级生成）；进程重载换新 id，主进程按流独立记忆游标；
 * - seq：流内全进程单调递增（模块级计数）。main 只接受「该流 seq 严格更大」的消息——
 *   这是跟随链路时序保证的传输端锚点：乱序/重放一律丢弃，永不回退。
 */
export interface StageRectReport {
  streamId: string
  seq: number
  rect: StageRect
}

/** 载荷守卫：{streamId, seq, rect}。 */
export function isStageRectReport(v: unknown): v is StageRectReport {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const rect = r['rect']
  return (
    typeof r['streamId'] === 'string' &&
    r['streamId'] !== '' &&
    typeof r['seq'] === 'number' &&
    Number.isInteger(r['seq']) &&
    typeof rect === 'object' &&
    rect !== null &&
    typeof (rect as Record<string, unknown>)['x'] === 'number' &&
    typeof (rect as Record<string, unknown>)['y'] === 'number' &&
    typeof (rect as Record<string, unknown>)['width'] === 'number' &&
    typeof (rect as Record<string, unknown>)['height'] === 'number'
  )
}

/** 收编形态：embedded = 经官方 --wid 收编进壳（owned 顶层窗口）；floating = 收编失败，浮动窗口降级（Godot 继续运行）。 */
export type EmbedMode = 'embedded' | 'floating'

export interface EmbedResult {
  mode: EmbedMode
  pid: number
  /** mode === 'embedded' 时为被收编窗口的 HWND；floating 时为 null */
  hwnd: number | null
  /** mode === 'floating' 时的降级原因（错误码） */
  reason: string | null
}

export type ShellEvent =
  | { type: 'godot-exit'; pid: number; code: number | null }
  | { type: 'embedded'; pid: number; hwnd: number }
  | { type: 'floating'; pid: number; reason: string }

/** 业务错误码：renderer 按 code 结构化分流，message 仅作展示。 */
export const ErrorCode = {
  /** Godot 进程启动失败（路径不存在 / spawn 失败） */
  GodotSpawnFailed: 'E_GODOT_SPAWN_FAILED',
  /** 等待 Godot 顶层窗口超时 */
  GodotWindowTimeout: 'E_GODOT_WINDOW_TIMEOUT',
  /** 收编失败兜底归类（非预期错误路径的降级原因） */
  EmbedFailed: 'E_EMBED_FAILED',
  /** 当前没有可解除的收编 */
  NotEmbedded: 'E_NOT_EMBEDDED'
} as const

/** 统一响应信封：c=0 正常；c 为业务错误码字符串时 data 恒为 null、message 仅展示。 */
export type Envelope<T> = { c: 0; data: T } | { c: string; data: null; message: string }

export function ok<T>(data: T): Envelope<T> {
  return { c: 0, data }
}

export function err(code: string, message: string): Envelope<never> {
  return { c: code, data: null, message }
}

/** 信封解包（renderer 便捷面）：c≠0 抛 Error（code 结构化前缀，message 仅展示）。 */
export function unwrapEnvelope<T>(env: Envelope<T>): T {
  if (env.c === 0) return env.data
  throw new Error(`${env.c}: ${env.message}`)
}

/* ============================== chat（M3） ============================== */

/** 一次 agent run 的终态：正常完成 / 被中止 / 出错。 */
export type ChatRunStatus = 'completed' | 'aborted' | 'error'

/**
 * chat 事件流（main → renderer）：Cline SDK 事件经 main 投影后的 IPC 子集。
 * 每个事件恒带 threadId（run 归属会话；renderer 按 threadId 分流：舞台只消费当前会话事件，
 * 侧栏运行指示消费 run-started/run-finished）。覆盖 text/reasoning delta + tool-call 两类 + run 终态。
 */
export type ChatEvent =
  | { type: 'run-started'; threadId: string }
  | { type: 'reasoning-delta'; threadId: string; text: string }
  | { type: 'text-delta'; threadId: string; text: string }
  | { type: 'tool-call'; threadId: string; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-result'; threadId: string; toolCallId: string; output: unknown; isError: boolean }
  | {
      type: 'run-finished'
      threadId: string
      status: ChatRunStatus
      outputText: string
      errorMessage: string | null
    }

/** threadId 附加前的投影载荷：chat/events.ts 纯函数的返回面（threadId 由 ChatService emit 单点附加）。 */
export type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type ProjectedChatEvent = DistributedOmit<ChatEvent, 'threadId'>

/** chat 消息 part：文本 / 思考（reasoning）/ 工具调用（自有消息模型，UI 库仅作渲染器）。 */
export interface ChatReasoningPart {
  type: 'reasoning'
  /** 流式累积的思考文本 */
  text: string
}

export interface ChatToolCallPart {
  type: 'tool-call'
  toolCallId: string
  toolName: string
  /** 入参的稳定 JSON 序列化（折叠更新时不变） */
  argsText: string
  /** 到达 tool-result 事件后填充 */
  output: unknown
  isError: boolean
  /** run 未完成且无结果时为 true（渲染执行中状态） */
  running: boolean
}

export type ChatMessagePart = { type: 'text'; text: string } | ChatReasoningPart | ChatToolCallPart

/** chat 消息（renderer 自有 store 的行模型）。 */
export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  parts: ChatMessagePart[]
}

/** 折叠投影的容器状态：消息列表 + run 游标（折叠状态机的工作状态，UI 只消费其投影）。 */
export interface ChatProjection {
  messages: ChatMessage[]
  isRunning: boolean
  /** 最近一次 error 终态的 errorMessage；run-started 时清空。 */
  lastError: string | null
  /** 当前 run 的 assistant 消息 id（isRunning=false 时为 null）——折叠状态机游标。 */
  currentAssistantId: string | null
}

/** chat IPC 载荷校验：main 对 renderer send/invoke 载荷一律先验形状（不可信输入）。 */
export function isChatSendPayload(v: unknown): v is { text: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['text'] === 'string'
}

/* ============================== chat 会话（thread） ============================== */

/** chat 会话元数据（列表面；不含消息与快照）。createdAt/updatedAt 为 ISO 字符串；恒项目绑定。 */
export interface ChatThreadMeta {
  id: string
  projectId: string
  title: string
  createdAt: string
  updatedAt: string
}

/** 切换会话的返回：元数据 + 快照投影出的历史消息（无快照时 messages 为空数组）。 */
export interface ChatThreadPayload {
  thread: ChatThreadMeta
  messages: ChatMessage[]
}

/** 载荷守卫：{projectId, title?}（projectId 必填——thread 恒项目绑定；title 可省略或空串 → main 取默认标题）。 */
export function isThreadCreatePayload(v: unknown): v is { projectId: string; title?: string } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (typeof r['projectId'] !== 'string' || r['projectId'] === '') return false
  const t = r['title']
  return t === undefined || typeof t === 'string'
}

/** 载荷守卫：{projectId?}（按项目过滤会话列表）。 */
export function isThreadListPayload(v: unknown): v is { projectId?: string } {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object') return false
  const p = (v as Record<string, unknown>)['projectId']
  return p === undefined || typeof p === 'string'
}

/** 载荷守卫：{threadId}。 */
export function isThreadRefPayload(v: unknown): v is { threadId: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['threadId'] === 'string'
}

/** 载荷守卫：{threadId, title}（title 必须非空）。 */
export function isThreadRenamePayload(v: unknown): v is { threadId: string; title: string } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return typeof r['threadId'] === 'string' && typeof r['title'] === 'string' && r['title'] !== ''
}

/* ============================== 项目管理 ============================== */

/** 项目实体投影（与 gateway ProjectRow 同构；IPC 面的展示 SSOT）。 */
export interface ProjectInfo {
  id: string
  name: string
  /** 展示描述；null = 未填写（PATCH null = 清空） */
  description: string | null
  path: string
  createdAt: string
  lastOpenedAt: string
  /** 归档时间；null = 活跃 */
  archivedAt: string | null
}

/** 三模式创建载荷（判别 union，与 gateway ProjectCreateBody 同构）。 */
export type ProjectCreatePayload =
  | { mode: 'template'; name: string; description?: string; dir: string; template: 'minimal-2d' }
  | { mode: 'empty'; name: string; description?: string; dir: string }
  | { mode: 'register'; name?: string; description?: string; dir: string; injectPlugin: boolean }

/** 创建返回（判别 union）：created 含落地耗时；registered 零复制。 */
export type ProjectCreateOutcome =
  | { kind: 'created'; project: ProjectInfo; importMs: number; smokeMs: number | null; filesCopied: number }
  | { kind: 'registered'; project: ProjectInfo }

/** 更新载荷：PATCH 语义（缺省 = 不动；description null = 清空；path 恒不可改）。 */
export interface ProjectUpdatePayload {
  projectId: string
  name?: string
  description?: string | null
}

/** 登记预检结果（只读探测）。 */
export interface ProjectPrecheck {
  valid: boolean
  hasProjectGodot: boolean
  hasPlugin: boolean
}

/** test_run 返回（失败时 gateway 抛 E_TEST_FAILED 业务错误，含输出尾迹）。 */
export interface TestRunResult {
  passed: number
  failed: number
  exitCode: number
  durationMs: number
  stdoutTail: string
  stderrTail: string
}

/** embed 载荷：缺省 = 官方 demo（M0 回归）；带 projectId = 项目感知试玩。 */
export interface EmbedPayload {
  projectId?: string
}

/** 载荷守卫：embed 可无载荷（demo）或 {projectId}。 */
export function isEmbedPayload(v: unknown): v is EmbedPayload {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object') return false
  const p = (v as Record<string, unknown>)['projectId']
  return p === undefined || typeof p === 'string'
}

/** 载荷守卫：全局选中 {projectId: string|null}。 */
export function isProjectSelectPayload(v: unknown): v is { projectId: string | null } {
  if (typeof v !== 'object' || v === null) return false
  const p = (v as Record<string, unknown>)['projectId']
  return p === null || (typeof p === 'string' && p !== '')
}

/** 载荷守卫：三模式创建体（判别）。 */
export function isProjectCreatePayload(v: unknown): v is ProjectCreatePayload {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const dirOk = typeof r['dir'] === 'string' && r['dir'] !== ''
  const descOk = r['description'] === undefined || typeof r['description'] === 'string'
  if (!descOk) return false
  if (r['mode'] === 'template') {
    return typeof r['name'] === 'string' && r['name'] !== '' && dirOk && r['template'] === 'minimal-2d'
  }
  if (r['mode'] === 'empty') {
    return typeof r['name'] === 'string' && r['name'] !== '' && dirOk
  }
  if (r['mode'] === 'register') {
    const nameOk = r['name'] === undefined || (typeof r['name'] === 'string' && r['name'] !== '')
    return nameOk && dirOk && typeof r['injectPlugin'] === 'boolean'
  }
  return false
}

/** 载荷守卫：项目更新 {projectId, name?, description?}（至少一项可变字段）。 */
export function isProjectUpdatePayload(v: unknown): v is ProjectUpdatePayload {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (typeof r['projectId'] !== 'string' || r['projectId'] === '') return false
  const nameOk = r['name'] === undefined || (typeof r['name'] === 'string' && r['name'] !== '')
  const descOk = r['description'] === undefined || r['description'] === null || typeof r['description'] === 'string'
  const hasAny = r['name'] !== undefined || r['description'] !== undefined
  return nameOk && descOk && hasAny
}

/** 载荷守卫：登记预检 {dir}。 */
export function isProjectPrecheckPayload(v: unknown): v is { dir: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['dir'] === 'string' && (v as Record<string, unknown>)['dir'] !== ''
}

/** 载荷守卫：{projectId}。 */
export function isProjectRefPayload(v: unknown): v is { projectId: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['projectId'] === 'string'
}
