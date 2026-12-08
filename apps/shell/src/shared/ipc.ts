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
  /** invoke：读取本窗项目的文件树（受控遍历；无载荷，按 sender 窗口绑定解析项目） */
  fsTree: 'fs:tree',
  /** invoke：读取本窗项目内单文件做预览（受控读取：路径监禁 + 扩展白名单 + 大小上限）；载荷 {path}（fs:tree 给出的项目内 POSIX 相对路径） */
  fsRead: 'fs:read',
  /** send：main → renderer，项目文件树变更事件（fs watch 合并去抖后的推送） */
  fsEvents: 'fs:events',
  /** invoke：renderer → main，发送一条用户消息并启动 agent run（连接 = 载荷指定 connector，发送时生效） */
  chatSend: 'chat:send',
  /** invoke：renderer → main，中止当前 run */
  chatAbort: 'chat:abort',
  /** send：main → renderer，chat 事件流（ChatEvent） */
  chatEvents: 'chat:events',
  /** invoke：列出 chat 会话（thread）元数据（不含消息；恒绑定本窗项目）；返回 ChatThreadsListPayload（含在途 run 归属） */
  chatThreadsList: 'chat:threads:list',
  /** invoke：新建 chat 会话；载荷可选 {title}（恒绑定本窗项目） */
  chatThreadsNew: 'chat:threads:new',
  /** invoke：归档 chat 会话（软删标记）；载荷 {threadId} */
  chatThreadsArchive: 'chat:threads:archive',
  /** invoke：切换到指定会话；载荷 {threadId}；返回会话元数据 + 快照投影消息 */
  chatThreadsSelect: 'chat:threads:select',
  /** invoke：删除会话；载荷 {threadId}（改名无 IPC 面：标题落定单点在 main run 终态） */
  chatThreadsDelete: 'chat:threads:delete',
  /** invoke：chat agent 的 MCP 有效面（合并配置 + 连接状态；agent 模式下触发单飞连接收敛后返回） */
  chatMcpServers: 'chat:mcp-servers',
  /** invoke：chat agent 的 skills 列表（三根目录有效合并 + 来源标记） */
  chatSkills: 'chat:skills',
  /** invoke：读取某层 MCP 原始配置（设置对话框编辑数据源）；载荷 {layer} */
  chatMcpConfigGet: 'chat:mcp-config:get',
  /** invoke：保存某层 MCP server（校验 + 写回 + 重建 agent）；载荷 {layer, name, transport} */
  chatMcpServerSave: 'chat:mcp-server:save',
  /** invoke：删除某层 MCP server（写回 + 重建 agent）；载荷 {layer, name} */
  chatMcpServerDelete: 'chat:mcp-server:delete',
  /** invoke：丢弃当前 agent 与 MCP 连接，下次 send 重建（手工改配置文件后的生效入口） */
  chatAgentReload: 'chat:agent-reload',
  /** invoke：provider 白名单目录（后端定义的厂商接入定义投影） */
  chatProvidersList: 'chat:providers:list',
  /** invoke：connector 列表（apiKey 恒掩码回显；含激活标记） */
  chatConnectorsList: 'chat:connectors:list',
  /** invoke：保存 connector（新建/更新判别于 id；校验 + 写回）；载荷 ConnectorSaveInput */
  chatConnectorSave: 'chat:connector:save',
  /** invoke：删除 connector（写回）；载荷 {id} */
  chatConnectorDelete: 'chat:connector:delete',
  /** invoke：测试连接（GET /models 探测鉴权，零 token 成本）；载荷 ConnectorSaveInput 形态（apiKey 留空 + 带 id = 用已存密钥） */
  chatConnectorTest: 'chat:connector:test',
  /** invoke：读取项目元数据（<项目>/.anfogame/project.json）；载荷 {path}；缺 .anfogame 视为未登记 */
  projectReadMeta: 'project:read-meta',
  /** invoke：三模式创建项目（template/empty/register，判别载荷）；落目录 + project.json */
  projectCreate: 'project:create',
  /** invoke：更新项目元数据（name/description）；载荷 {path, name?, description?(null=清空)} */
  projectUpdate: 'project:update',
  /** invoke：登记预检（只读：project.godot / 插件 / 配套补丁探测）；载荷 {dir} */
  projectPrecheck: 'project:precheck',
  /** invoke：启动项目配套；载荷 {path, mode}——mode=window 额外确保 workspace 窗（重复启动已有窗 = 聚焦，已有静默会话 = 挂窗升级）；mode=silent 只确保配套（不开窗，原地拉起 gateway/editor） */
  appLaunchProject: 'app:launch-project',
  /** invoke：停止项目配套（gateway+headless 编辑器+试玩实例全套终止；窗开着则一并关闭）；载荷 {path} */
  appStopProject: 'app:stop-project',
  /** send：main → renderer，项目配套状态流（gateway/editor starting|ready|error；workspace 横幅消费；launcher 作失效信号重拉 companion-list） */
  companionStatus: 'app:companion-status',
  /** invoke：查询本窗项目配套当前状态（workspace 窗刷新/重载后重播 main 单源状态；无配套窗返回 null） */
  appCompanionStatusOf: 'app:companion-status-of',
  /** invoke：查询全部运行中配套的运行信息（launcher 运行信息块数据源；含状态/窗口开合/地址/token） */
  appCompanionList: 'app:companion-list',
  /** invoke：原生目录选择（openDirectory+createDirectory）；载荷 {title, defaultPath?}（defaultPath 非空 = 起始目录，缺省回落用户文档目录）；返回绝对路径或 null */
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
  NotEmbedded: 'E_NOT_EMBEDDED',
  /** 场景启动参数非法（越界/绝对路径/空段/非场景扩展名/文件不存在） */
  GodotBadScene: 'E_GODOT_BAD_SCENE',
  /** fs:read 路径非法（绝对路径/反斜杠/空段/.. 段/越出项目根） */
  FsBadPath: 'E_FS_BAD_PATH',
  /** fs:read 目标不存在（或不是常规文件） */
  FsNotFound: 'E_FS_NOT_FOUND',
  /** fs:read 目标类型不支持预览（扩展名不在白名单，或文本白名单内但内容为二进制） */
  FsUnsupported: 'E_FS_UNSUPPORTED',
  /** fs:read 目标超过预览大小上限 */
  FsTooLarge: 'E_FS_TOO_LARGE',
  /** fs:read 读盘失败（IO/权限） */
  FsReadFailed: 'E_FS_READ_FAILED'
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

/* ============================== 项目文件树（fs:tree / fs:events） ============================== */

/** 项目文件树节点（fs:tree 返回面；renderer 的 FileNode 必须是本类型别名，禁止手写同构模型）。 */
export interface FsNode {
  name: string
  /** 项目内相对路径（POSIX 分隔符） */
  path: string
  type: 'file' | 'dir'
  children?: FsNode[]
}

/** 项目文件树变更事件（fs watch 合并去抖后的推送；renderer 收到即重调 fs:tree）。 */
export type FsChangedEvent = { type: 'fs-changed' }

/** fs:read 判别返回：文本（超限截断标记）/ 图片（dataUrl 直渲）。 */
export type FsReadResult =
  | { kind: 'text'; content: string; /** 超 FS_READ_TEXT_MAX_BYTES 截断 */ truncated: boolean; /** 文件完整字节大小 */ size: number }
  | { kind: 'image'; dataUrl: string; size: number }

/** 载荷守卫：{path} 项目内相对路径（非空）。 */
export function isFsReadPayload(v: unknown): v is { path: string } {
  if (typeof v !== 'object' || v === null) return false
  const p = (v as Record<string, unknown>)['path']
  return typeof p === 'string' && p !== ''
}

/* ============================== 场景（scene） ============================== */

/**
 * 场景文件扩展名白名单（场景直跑唯一合法扩展名集合）。
 * 单点 SSOT：main 侧 normalizeSceneArg 校验 + renderer 侧场景清单过滤共用同一常量（禁手写同构副本）。
 */
export const SCENE_EXTENSIONS = ['.tscn', '.scn'] as const

/** 路径是否为场景文件（扩展名白名单，大小写不敏感）。 */
export function isScenePath(p: string): boolean {
  const lower = p.toLowerCase()
  return SCENE_EXTENSIONS.some((ext) => lower.endsWith(ext))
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
  | { type: 'tool-call-preparing'; threadId: string }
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

/** chat 消息图片 part（用户消息附件缩略）：dataUrl 为渲染源（发送路径可为 objectURL 预览，run 终态快照回填后恒为 dataUrl）。 */
export interface ChatImagePart {
  type: 'image'
  dataUrl: string
  mediaType: ChatImageMime
  /** 附件名（回显展示；快照投影时按 metadata.imageNames 对齐） */
  name?: string
}

export type ChatMessagePart = { type: 'text'; text: string } | ChatReasoningPart | ChatToolCallPart | ChatImagePart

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
  /** 模型正在流式生成工具入参（SDK tool-call-delta 的瞬态信号；非 part 不落 messages，
   *  快照装载天然无残留）。tool-started / run 起止清零。 */
  toolPreparing: boolean
  /** 最近一次 error 终态的 errorMessage；run-started 时清空。 */
  lastError: string | null
  /** 当前 run 的 assistant 消息 id（isRunning=false 时为 null）——折叠状态机游标。 */
  currentAssistantId: string | null
}

/* ============================== chat 图片附件（send 载荷 + 限额 SSOT） ============================== */

/**
 * 图片附件限额（renderer 前置校验与 main 域校验共用单一来源）。
 * 对齐 @cline/llms 0.2.2 实测限额（providers.js 常量 k1/ke/y1）：单图编码后 5MB / 解码后 6MB /
 * 单次模型请求累计媒体 8MB——SDK 对超限图片是「静默占位文本」降级（run 不中断、模型看不到图），
 * 与 fail-fast 冲突，故 main 在构造 AgentMessage 前预检拦截。maxCount 是产品上限（≤ 累计限额的合理值）。
 */
export const CHAT_IMAGE_LIMITS = {
  /** 单次发送最大图片数 */
  maxCount: 4,
  /** 单图 base64 编码后字节上限（5,242,880 = 5MB） */
  maxEncodedBytes: 5_242_880,
  /** 单图解码后字节上限（6,291,456 = 6MB） */
  maxDecodedBytes: 6_291_456,
  /** MIME 白名单（与 SDK 白名单同集：png/jpeg/gif/webp） */
  mimeWhitelist: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
} as const

/** 白名单 MIME（从限额常量派生，禁止手写重复）。 */
export type ChatImageMime = (typeof CHAT_IMAGE_LIMITS.mimeWhitelist)[number]

/** MIME 白名单判定（信任边界收窄）。 */
export function isChatImageMime(v: unknown): v is ChatImageMime {
  return typeof v === 'string' && (CHAT_IMAGE_LIMITS.mimeWhitelist as readonly string[]).includes(v)
}

/**
 * chat:send 图片附件（判别 union）：
 * - path 型：本地文件（文件选择/拖拽；main 读盘并做 magic bytes 嗅探，防扩展名伪造）；
 * - dataUrl 型：粘贴/截图（renderer 已编码为 data URL；main 解析后同样嗅探复核）。
 * mediaType 是声明值（renderer 按 File.type/扩展名归一化）；main 以嗅探结果为准，不符即结构化拒绝。
 */
export type ChatSendImage = { path: string; mediaType: ChatImageMime; name: string } | { dataUrl: string; mediaType: ChatImageMime; name: string }

/** 载荷守卫：单个图片附件（path/dataUrl 二选一、mediaType 白名单、name 非空）。 */
export function isChatSendImage(v: unknown): v is ChatSendImage {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (typeof r['name'] !== 'string' || r['name'] === '') return false
  if (!isChatImageMime(r['mediaType'])) return false
  const path = r['path']
  const dataUrl = r['dataUrl']
  if (typeof path === 'string' && path !== '' && dataUrl === undefined) return true
  if (typeof dataUrl === 'string' && dataUrl !== '' && path === undefined) return true
  return false
}

/** chat IPC 载荷校验：main 对 renderer send/invoke 载荷一律先验形状（不可信输入）。 */
export function isChatSendPayload(
  v: unknown
): v is { text: string; connectorId: string; modelId: string; images?: ChatSendImage[] } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (
    !(
      typeof r['text'] === 'string' &&
      typeof r['connectorId'] === 'string' &&
      r['connectorId'] !== '' &&
      typeof r['modelId'] === 'string' &&
      r['modelId'] !== ''
    )
  ) {
    return false
  }
  // images 可省略（无附件）；给值则须为非空数组、条数不超限、逐项形状合法（空数组视为冗余载荷拒绝）
  const images = r['images']
  if (images === undefined) return true
  if (!Array.isArray(images) || images.length === 0 || images.length > CHAT_IMAGE_LIMITS.maxCount) return false
  return images.every((x) => isChatSendImage(x))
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

/** chat 会话列表返回（chat:threads:list）：元数据 + 在途 run 归属（刷新/装载后恢复侧栏运行指示单源）。 */
export interface ChatThreadsListPayload {
  threads: ChatThreadMeta[]
  /**
   * 在途 run 的会话 id 集（多会话并行，每会话独立 run）；空数组 = 无在途 run。
   * 单源 = main runState（Map<threadId, RunState>），事件流是权威推面，此值供装载恢复。
   */
  runningThreadIds: string[]
}

/**
 * 切换会话的返回：元数据 + 快照投影出的历史消息（无快照时 messages 为空数组）。
 * running=true = 该会话存在在途 run：messages 已并入 main 活投影（run 期间累积的
 * 用户消息与 assistant 流式内容，刷新/切会话后由此完整恢复），后续 IPC 事件将按
 * 续流状态（resumeLiveRun）继续折叠进尾部 assistant 消息。
 */
export interface ChatThreadPayload {
  thread: ChatThreadMeta
  messages: ChatMessage[]
  running: boolean
  /**
   * 该会话快照记录的上次 run 失败原因（快照 status=failed 时为错误文本；成功/中止为 null，
   * SSOT = AgentRuntimeStateSnapshot.lastError，SDK 在成功 run 后清除）。
   * renderer 装载时恢复错误横幅——run 级失败（供应商配额/网络等）跨切会话/刷新可见不静默。
   */
  lastError: string | null
}

/** 载荷守卫：{title?}（title 可省略或空串 → main 取默认标题；会话恒绑定本窗项目）。 */
export function isThreadCreatePayload(v: unknown): v is { title?: string } {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object') return false
  const t = (v as Record<string, unknown>)['title']
  return t === undefined || typeof t === 'string'
}

/** 载荷守卫：{threadId}。 */
export function isThreadRefPayload(v: unknown): v is { threadId: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['threadId'] === 'string'
}

/* ============================== chat agent 扩展（MCP + skills） ============================== */

/** MCP 配置层：项目 <项目>/.anfogame/mcp.json 或全局 ~/.anfogame/mcp.json（同名项目覆盖全局）。 */
export type McpConfigLayer = 'project' | 'global'

/** stdio transport DTO（与 @cline/sdk McpStdioTransportConfig 同构；对应关系由契约测试锁定）。 */
export interface McpStdioTransportDto {
  type: 'stdio'
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
}

/** 远程 transport DTO（sse / streamableHttp；与 @cline/sdk 同名配置同构）。 */
export interface McpRemoteTransportDto {
  type: 'sse' | 'streamableHttp'
  url: string
  headers?: Record<string, string>
}

export type McpTransportDto = McpStdioTransportDto | McpRemoteTransportDto

/**
 * 某层 MCP 原始条目（编辑数据源 + 保存体）＝ 扁平 transport 形态 + 注册级字段
 * （SDK parseMcpServerRegistration 直接接受；`timeout` 为 Cline settings 键，映射注册级 timeoutSeconds）。
 */
export interface McpStdioServerEntryDto extends McpStdioTransportDto {
  disabled?: boolean
  timeout?: number
}

export interface McpRemoteServerEntryDto extends McpRemoteTransportDto {
  disabled?: boolean
  timeout?: number
}

export type McpServerEntryDto = McpStdioServerEntryDto | McpRemoteServerEntryDto

/** MCP 有效面单行（合并配置 × 连接状态；chat:mcp-servers 返回面）。 */
export interface McpServerView {
  name: string
  /** 配置来源层（同名时项目覆盖全局，source 记胜出层） */
  source: McpConfigLayer
  transportType: string
  disabled: boolean
  status: 'connected' | 'connecting' | 'disconnected' | 'error'
  toolCount: number
  lastError: string | null
}

/** 技能列表行（chat:skills 返回面；SKILL.md 规范的 name+description 投影）。 */
export interface SkillView {
  name: string
  description: string
  /** 发现来源：项目 > ~/.anfogame/skills > ~/.agents/skills */
  source: 'project' | 'anfogame' | 'agents'
}

/** 某层 MCP 原始配置（chat:mcp-config:get 返回面；编辑数据源）。 */
export interface McpConfigPayload {
  servers: Record<string, McpServerEntryDto>
}

function isMcpConfigLayer(v: unknown): v is McpConfigLayer {
  return v === 'project' || v === 'global'
}

function isStringRecord(v: unknown): v is Record<string, string> {
  if (typeof v !== 'object' || v === null) return false
  return Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string')
}

function isMcpTransportDto(v: unknown): v is McpTransportDto {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (r['type'] === 'stdio') {
    const argsOk = r['args'] === undefined || (Array.isArray(r['args']) && (r['args'] as unknown[]).every((x) => typeof x === 'string'))
    const cwdOk = r['cwd'] === undefined || typeof r['cwd'] === 'string'
    const envOk = r['env'] === undefined || isStringRecord(r['env'])
    return typeof r['command'] === 'string' && r['command'] !== '' && argsOk && cwdOk && envOk
  }
  if (r['type'] === 'sse' || r['type'] === 'streamableHttp') {
    const headersOk = r['headers'] === undefined || isStringRecord(r['headers'])
    return typeof r['url'] === 'string' && r['url'] !== '' && headersOk
  }
  return false
}

function isMcpServerEntryDto(v: unknown): v is McpServerEntryDto {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const timeoutOk =
    r['timeout'] === undefined ||
    (typeof r['timeout'] === 'number' && Number.isInteger(r['timeout']) && r['timeout'] > 0)
  const disabledOk = r['disabled'] === undefined || typeof r['disabled'] === 'boolean'
  return isMcpTransportDto(r) && disabledOk && timeoutOk
}

/** 载荷守卫：{layer}。 */
export function isMcpConfigGetPayload(v: unknown): v is { layer: McpConfigLayer } {
  return typeof v === 'object' && v !== null && isMcpConfigLayer((v as Record<string, unknown>)['layer'])
}

/** 载荷守卫：{layer, name, entry}（name 非空、entry 判别校验）。 */
export function isMcpServerSavePayload(v: unknown): v is { layer: McpConfigLayer; name: string; entry: McpServerEntryDto } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return isMcpConfigLayer(r['layer']) && typeof r['name'] === 'string' && r['name'] !== '' && isMcpServerEntryDto(r['entry'])
}

/** 载荷守卫：{layer, name}（name 非空）。 */
export function isMcpServerDeletePayload(v: unknown): v is { layer: McpConfigLayer; name: string } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return isMcpConfigLayer(r['layer']) && typeof r['name'] === 'string' && r['name'] !== ''
}

/* ============================== chat 模型连接（provider 目录 + connector CRUD） ============================== */

/** provider 目录模型条目：id + 视觉（图片输入）能力标注。 */
export interface ProviderModelView {
  id: string
  /**
   * 目录声明该模型支持图片输入（原生多模态）。仅作发送前提示（非硬门控——标注可能过时，
   * customModels 自填模型无标注 → 视为未知不提示；端点报错由 fail-fast 结构化透出兜底）。
   */
  vision: boolean
}

/** provider 目录投影（chat:providers:list 返回面；requestBody 等实现细节不进 IPC 面）。 */
export interface ProviderView {
  id: string
  label: string
  /** null = 该 provider 无默认端点（connector 必填 baseUrl） */
  defaultBaseUrl: string | null
  models: readonly ProviderModelView[]
  /** null = 必须手填模型 */
  defaultModelId: string | null
}

/** connector 列表行（chat:connectors:list 返回面；apiKey 恒掩码，明文不出主进程）。 */
export interface ConnectorView {
  id: string
  name: string
  providerId: string
  /** 可用模型有效集 = provider 目录清单 ∪ connector 额外添加（复数；选择器按连接分组展示组内全部） */
  models: string[]
  /** null = 用 provider 目录默认端点 */
  baseUrl: string | null
  apiKeyMasked: string
  /** 启用：停用连接不出现在模型选择器、发送拒绝 */
  enabled: boolean
  createdAt: string
}

/**
 * connector 保存体（新建/更新判别于 id；chat:connector:save 载荷）。
 * apiKey：新建必填非空；更新留空 = 保留已存密钥。baseUrl：空/null = 用 provider 目录默认端点。
 * customModels：额外添加的模型增量（未传 = 保留原增量；新建缺省 []）；有效集 = provider 目录 ∪ 增量，须 ≥1。
 * enabled：缺省 true（新建）；更新未传 = 保留原值（PATCH 语义：缺省 ≠ 重置）。
 */
export interface ConnectorSaveInput {
  /** 有值 = 更新（必须已存在）；无值 = 新建 */
  id?: string
  name: string
  providerId: string
  /** 额外添加的模型增量（provider 目录清单自动并入有效集，无需在此重复） */
  customModels?: string[]
  apiKey?: string
  baseUrl?: string | null
  enabled?: boolean
}

/** 测试连接结果（chat:connector:test 返回面；探测 GET /models 鉴权，零 token 成本）。 */
export interface ConnectorTestResult {
  ok: boolean
  /** 人类可读结果说明（成功/失败原因/端点不支持探测的提示） */
  detail: string
}

/** 载荷守卫：ConnectorSaveInput（id 可选；字符串字段非空约束在 main 域层细化，这里挡形状）。 */
export function isConnectorSavePayload(v: unknown): v is ConnectorSaveInput {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const idOk = r['id'] === undefined || typeof r['id'] === 'string'
  const nameOk = typeof r['name'] === 'string'
  const providerOk = typeof r['providerId'] === 'string' && r['providerId'] !== ''
  const modelsOk = r['customModels'] === undefined || (Array.isArray(r['customModels']) && (r['customModels'] as unknown[]).every((x) => typeof x === 'string'))
  const keyOk = r['apiKey'] === undefined || typeof r['apiKey'] === 'string'
  const baseOk = r['baseUrl'] === undefined || r['baseUrl'] === null || typeof r['baseUrl'] === 'string'
  const enabledOk = r['enabled'] === undefined || typeof r['enabled'] === 'boolean'
  return idOk && nameOk && providerOk && modelsOk && keyOk && baseOk && enabledOk
}

/** 载荷守卫：{id}。 */
export function isConnectorIdPayload(v: unknown): v is { id: string } {
  if (typeof v !== 'object' || v === null) return false
  return typeof (v as Record<string, unknown>)['id'] === 'string' && (v as Record<string, unknown>)['id'] !== ''
}

/* ============================== 项目（项目即目录：元数据 = <项目>/.anfogame/project.json） ============================== */

/**
 * MCP 服务端（/mcp）鉴权模式：
 * - required = 外部客户端必须带 Authorization: Bearer <token>
 * - optional = 未带凭证即可接入（仅 /mcp 面；tools/audit/sessions/chat-threads 恒 fail-closed）
 * 解析优先级（壳侧单点 = main/mcp-auth.ts）：project.json 显式值 > env ANFOGAME_GATEWAY_MCP_AUTH > 内置默认（optional）。
 */
export type McpAuthMode = 'required' | 'optional'

/** 项目元数据（project.json 磁盘事实源的投影；注册表 = manager 页 localStorage 路径列表 + 发现）。 */
export interface ProjectMeta {
  /** 项目 id（登记/创建时生成 randomUUID 并写盘） */
  id: string
  name: string
  /** 展示描述；null = 未填写（PATCH null = 清空） */
  description: string | null
  /** 项目目录绝对路径（恒不可改——项目身份锚点） */
  path: string
  createdAt: string
  /** MCP 面鉴权模式（解析后的生效配置：project.json 显式值 > env > 内置默认） */
  mcpAuth: McpAuthMode
  /**
   * project.json 是否显式写了 mcpAuth（false = 未显式设置，生效值来自 env/内置默认）。
   * UI 据此区分「用户显式选了免鉴权」与「默认免鉴权」：未显式设置时运行信息块不显示「未启用鉴权」。
   */
  mcpAuthExplicit: boolean
}

/** 三模式创建载荷（判别 union；与 manager 页对话框同构）。 */
export type ProjectCreatePayload =
  | { mode: 'template'; name: string; description?: string; dir: string; template: 'minimal-2d'; mcpAuth?: McpAuthMode }
  | { mode: 'empty'; name: string; description?: string; dir: string; mcpAuth?: McpAuthMode }
  | { mode: 'register'; name?: string; description?: string; dir: string; injectPlugin: boolean; mcpAuth?: McpAuthMode }

/** 创建返回（判别 union）：created 含落地耗时；registered 零复制（注入时含一次 import）。 */
export type ProjectCreateOutcome =
  | { kind: 'created'; project: ProjectMeta; importMs: number; smokeMs: number | null; filesCopied: number }
  | { kind: 'registered'; project: ProjectMeta }

/** 登记预检结果（只读探测：目录/插件/配套补丁）。 */
export interface ProjectPrecheck {
  valid: boolean
  hasProjectGodot: boolean
  hasPlugin: boolean
  /** 插件已含端口补丁（多项目并行前提；缺失时需勾选「安装/修复配套」补写） */
  hasPortPatch: boolean
}

/** 项目配套状态（workspace 顶部徽标；main → renderer 推送）。 */
export type CompanionStatus = {
  projectId: string
  gateway: 'starting' | 'ready' | 'error'
  /** 编辑器（editor_start 常驻）状态；gateway ready 前恒 starting */
  editor: 'starting' | 'ready' | 'error'
  /** error 时的结构化说明（code: message） */
  detail: string | null
}

/** 运行中配套的接口地址组（companionAddresses 单点生成；全部 loopback）。 */
export interface CompanionAddresses {
  /** gateway HTTP 面（工具 + /health + 审计 + /mcp） */
  httpUrl: string
  /** 编辑器插件拨入的 WS listener */
  wsUrl: string
  /** streamable-HTTP MCP 端点（Bearer token 鉴权） */
  mcpUrl: string
}

/** 全部运行中配套的运行信息（app:companion-list 返回面；launcher 运行信息块数据源）。 */
export interface CompanionRuntimeInfo extends CompanionStatus {
  /** workspace 窗是否已开（false = 静默运行，行内「打开窗口」入口可见） */
  windowOpen: boolean
  /** 关窗语义：true = 静默起源（关窗仅脱钩，配套继续运行，「打开窗口」常驻）；false = 窗起源（关窗即停配套） */
  detachOnClose: boolean
  addresses: CompanionAddresses
  /** gateway HTTP 面凭证（掩码展示 + 复制完整值；仅本壳与子进程共享、仅监听 loopback）；null = sidecar 尚未 spawn（启动极早期） */
  token: string | null
  /** 运行中实例的 MCP 面鉴权模式（spawn 期注入；与项目当前配置可能不同——改设置下次启动生效） */
  mcpAuth: McpAuthMode
}

/** 接口地址组生成（唯一生成点；main listInfo 投影消费，renderer 只展示不重组）。 */
export function companionAddresses(httpPort: number, wsPort: number): CompanionAddresses {
  const httpUrl = `http://127.0.0.1:${String(httpPort)}`
  return {
    httpUrl,
    wsUrl: `ws://127.0.0.1:${String(wsPort)}`,
    mcpUrl: `${httpUrl}/mcp`
  }
}

/** 启动模式：window = 确保配套 + 确保 workspace 窗；silent = 只确保配套（不开窗）。 */
export type LaunchMode = 'window' | 'silent'

/** app:launch-project 载荷：{path, mode}。 */
export interface LaunchProjectPayload {
  path: string
  mode: LaunchMode
}

/** 载荷守卫：{path, mode}。 */
export function isLaunchProjectPayload(v: unknown): v is LaunchProjectPayload {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return typeof r['path'] === 'string' && r['path'] !== '' && (r['mode'] === 'window' || r['mode'] === 'silent')
}

/** test_run 返回（agent 工具面专用；壳 UI 不直接消费）。 */
export interface TestRunResult {
  passed: number
  failed: number
  exitCode: number
  durationMs: number
  stdoutTail: string
  stderrTail: string
}

/** 收编载荷：scenePath 缺省 = 实机试玩（现有语义不变）；带值 = 直跑项目内指定场景（场景预览）。 */
export interface EmbedPayload {
  /** 项目内相对路径（POSIX 分隔符，可带 res:// 前缀）；缺省 = 实机试玩 */
  scenePath?: string
}

/** 载荷守卫：embed 可选载荷（无载荷或 {scenePath?}；scenePath 必须非空串）。 */
export function isEmbedPayload(v: unknown): v is EmbedPayload {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object') return false
  const s = (v as Record<string, unknown>)['scenePath']
  return s === undefined || (typeof s === 'string' && s !== '')
}

/** 载荷守卫：三模式创建体（判别）。 */
export function isProjectCreatePayload(v: unknown): v is ProjectCreatePayload {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const dirOk = typeof r['dir'] === 'string' && r['dir'] !== ''
  const descOk = r['description'] === undefined || typeof r['description'] === 'string'
  const authOk = r['mcpAuth'] === undefined || r['mcpAuth'] === 'required' || r['mcpAuth'] === 'optional'
  if (!descOk || !authOk) return false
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

/** project:update 载荷：{path, name?, description?, mcpAuth?}（至少一项可变字段；PATCH 语义，缺省 ≠ 重置）。 */
export interface ProjectUpdatePayload {
  path: string
  name?: string
  description?: string | null
  /** MCP 面鉴权模式（显式落 project.json；覆盖 env 默认） */
  mcpAuth?: McpAuthMode
}

/** 载荷守卫：项目元数据更新 {path, name?, description?, mcpAuth?}（至少一项可变字段）。 */
export function isProjectUpdatePayload(v: unknown): v is ProjectUpdatePayload {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (typeof r['path'] !== 'string' || r['path'] === '') return false
  const nameOk = r['name'] === undefined || (typeof r['name'] === 'string' && r['name'] !== '')
  const descOk = r['description'] === undefined || r['description'] === null || typeof r['description'] === 'string'
  const authOk = r['mcpAuth'] === undefined || r['mcpAuth'] === 'required' || r['mcpAuth'] === 'optional'
  const hasAny = r['name'] !== undefined || r['description'] !== undefined || r['mcpAuth'] !== undefined
  return nameOk && descOk && authOk && hasAny
}

/** 载荷守卫：路径引用 {path}。 */
export function isPathRefPayload(v: unknown): v is { path: string } {
  if (typeof v !== 'object' || v === null) return false
  const p = (v as Record<string, unknown>)['path']
  return typeof p === 'string' && p !== ''
}

/** 载荷守卫：目录选择 {title, defaultPath?}（defaultPath 传值必须非空串）。 */
export function isDialogPickDirectoryPayload(v: unknown): v is { title: string; defaultPath?: string } {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const defaultPathOk =
    r['defaultPath'] === undefined || (typeof r['defaultPath'] === 'string' && r['defaultPath'] !== '')
  return typeof r['title'] === 'string' && r['title'] !== '' && defaultPathOk
}
