/**
 * IPC 通道名与载荷类型：main / preload / renderer 三端共享的唯一契约（SSOT）。
 * 本文件必须保持零运行时依赖（不得 import electron），以便三端直接引用。
 */

export const IPC = {
  /** invoke：启动 Godot（stock 二进制 + 官方 demo）并收编其窗口 */
  embed: 'shell:embed',
  /** invoke：解除收编并停止 Godot 进程 */
  release: 'shell:release',
  /** send：renderer → main，占位 div 在内容区内的 DIP 矩形 */
  stageRect: 'shell:stage-rect',
  /** send：main → renderer，生命周期事件流 */
  events: 'shell:events',
  /** invoke：renderer → main，发送一条用户消息并启动 agent run */
  chatSend: 'chat:send',
  /** invoke：renderer → main，中止当前 run */
  chatAbort: 'chat:abort',
  /** send：main → renderer，chat 事件流（ChatEvent） */
  chatEvents: 'chat:events'
} as const

/** 占位 div 矩形（renderer 内容区坐标，CSS px == DIP，zoomFactor 恒为 1）。 */
export interface StageRect {
  x: number
  y: number
  width: number
  height: number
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

/* ============================== chat（M3） ============================== */

/** 一次 agent run 的终态：正常完成 / 被中止 / 出错。 */
export type ChatRunStatus = 'completed' | 'aborted' | 'error'

/**
 * chat 事件流（main → renderer）：Cline SDK 事件经 main 投影后的 IPC 子集。
 * v1 覆盖 text delta + tool-call 两类 + run 终态（vue.md §3）。
 * renderer 的折叠状态机（applyChatEvent）以本类型为唯一输入。
 */
export type ChatEvent =
  | { type: 'run-started' }
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-result'; toolCallId: string; output: unknown; isError: boolean }
  | { type: 'run-finished'; status: ChatRunStatus; outputText: string; errorMessage: string | null }

/** chat 消息 part：文本或工具调用（自有消息模型，UI 库仅作渲染器）。 */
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

export type ChatMessagePart = { type: 'text'; text: string } | ChatToolCallPart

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
