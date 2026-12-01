/**
 * gateway 错误码与结构化错误（fail-fast：不静默吞错，错误全链路显式可见）。
 * 信封语义与壳一致：{ c: 0, data } | { c: <错误码>, data: null, message }。
 */

export const ErrorCode = {
  /** 请求载荷非法（schema 校验失败 / 参数越界） */
  BadRequest: 'E_BAD_REQUEST',
  /** HTTP 面未配置凭证或凭证不匹配（fail-closed，承前代 F2） */
  AuthRequired: 'E_AUTH_REQUIRED',
  /** 项目不存在（注册表查无此 id） */
  ProjectNotFound: 'E_PROJECT_NOT_FOUND',
  /** 未指定 projectId 且 gateway 无全局选中项目（editor_start / test_run 的缺省解析失败） */
  ProjectNotSelected: 'E_PROJECT_NOT_SELECTED',
  /** chat 会话（thread）不存在 */
  ChatThreadNotFound: 'E_CHAT_THREAD_NOT_FOUND',
  /** 项目目录已存在且非空 */
  ProjectExists: 'E_PROJECT_EXISTS',
  /** 项目结构非法或缺关键文件（project.godot / 测试脚本），或 import、boot 冒烟未通过 */
  ProjectInvalid: 'E_PROJECT_INVALID',
  /** 路径越狱：目标落在当前项目 path（或禁写区）之外（R7） */
  PathEscaped: 'E_PATH_ESCAPED',
  /** 模板缺失（仓库 templates/ 不完整） */
  TemplateMissing: 'E_TEMPLATE_MISSING',
  /** vendored godot-ai 缺失（vendor/ 未按 VENDORING.md 就位） */
  VendorMissing: 'E_VENDOR_MISSING',
  /** 端口被占用（capability HTTP 口 / WS listener 口） */
  PortOccupied: 'E_PORT_OCCUPIED',
  /** Godot 二进制缺失 */
  GodotMissing: 'E_GODOT_MISSING',
  /** Godot 进程 spawn 失败 */
  GodotSpawnFailed: 'E_GODOT_SPAWN_FAILED',
  /** headless 编辑器失联 / 未就绪（看护 fail-fast，PLAN 组件职责） */
  EditorDown: 'E_EDITOR_DOWN',
  /** 测试执行失败（退出码非 0 或无测试摘要） */
  TestFailed: 'E_TEST_FAILED',
  /** 子进程执行超时（已按显式 PID 终止，R6） */
  Timeout: 'E_TIMEOUT',
  /** godot-ai op 执行失败（上游错误原样透传，不静默降级） */
  GodotAI: 'E_GODOT_AI',
  /** 未归类内部错误 */
  Internal: 'E_INTERNAL'
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

export class GatewayError extends Error {
  constructor(
    readonly code: ErrorCodeValue,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

export function isGatewayError(e: unknown): e is GatewayError {
  return e instanceof GatewayError
}

/** 统一响应信封：c=0 正常；c 为业务错误码时 data 恒为 null、message 仅展示。 */
export type Envelope<T> = { c: 0; data: T } | { c: string; data: null; message: string }

export function ok<T>(data: T): Envelope<T> {
  return { c: 0, data }
}

export function err(code: string, message: string): Envelope<never> {
  return { c: code, data: null, message }
}

/** 任意抛出物 → { code, message, details }（审计与信封共用）。
 * details 并入 message：外部驾驶者（MCP/HTTP）只看得到 code+message，
 * 排障必需的尾迹（stdoutTail 等）不随行会被截断在审计表里（M2 实测教训）。
 * 超长由调用方 RESULT_CAP 截断兜底。 */
export function describeError(e: unknown): { code: string; message: string } {
  if (isGatewayError(e)) {
    const tail = e.details === undefined ? '' : ` | ${JSON.stringify(e.details)}`
    return { code: e.code, message: e.message + tail }
  }
  return { code: ErrorCode.Internal, message: e instanceof Error ? e.message : String(e) }
}
