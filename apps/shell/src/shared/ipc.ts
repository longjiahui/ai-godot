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
  events: 'shell:events'
} as const

/** 占位 div 矩形（renderer 内容区坐标，CSS px == DIP，zoomFactor 恒为 1）。 */
export interface StageRect {
  x: number
  y: number
  width: number
  height: number
}

/** 收编形态：embedded = 已 SetParent 进壳；floating = 收编失败，浮动窗口降级（Godot 继续运行）。 */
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
  /** Win32 调用失败 */
  Win32Failed: 'E_WIN32_FAILED',
  /** SetParent 后校验未通过 */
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
