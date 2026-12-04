/**
 * gateway 错误码与结构化错误（fail-fast：不静默吞错，错误全链路显式可见）。
 * 信封语义与壳一致：{ c: 0, data } | { c: <错误码>, data: null, message }。
 */

export const ErrorCode = {
  /** 请求载荷非法（schema 校验失败 / 参数越界） */
  BadRequest: 'E_BAD_REQUEST',
  /** HTTP 面未配置凭证或凭证不匹配（fail-closed，承前代 F2） */
  AuthRequired: 'E_AUTH_REQUIRED',
  /** 项目结构非法或缺关键文件（project.godot / 测试脚本），或 import、boot 冒烟未通过 */
  ProjectInvalid: 'E_PROJECT_INVALID',
  /** chat 会话（thread）不存在 */
  ChatThreadNotFound: 'E_CHAT_THREAD_NOT_FOUND',
  /** 路径越狱：目标落在当前项目 path（或禁写区）之外（R7） */
  PathEscaped: 'E_PATH_ESCAPED',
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
  /** sand3d 运行环境未就绪（venv/runner 缺失；先跑 pnpm sand3d:setup） */
  Sand3dEnvMissing: 'E_SAND3D_ENV_MISSING',
  /** sand3d 程序执行失败（语法/运行时错误，traceback 尾部随行） */
  Sand3dProgramFailed: 'E_SAND3D_PROGRAM_FAILED',
  /** sand3d vendored 文档缺失或篇目不存在 */
  Sand3dDocsMissing: 'E_SAND3D_DOCS_MISSING',
  /** 快照目标未导入（缺 .import/导入缓存；先 editor_call scan_filesystem / reimport） */
  SnapshotNotImported: 'E_SNAPSHOT_NOT_IMPORTED',
  /** 快照目标无可渲染内容（空场景 / 无可见节点） */
  SnapshotEmpty: 'E_SNAPSHOT_EMPTY',
  /** 快照渲染进程失败（viewer 崩溃 / 无有效 SNAP_RESULT / 存 PNG 失败） */
  SnapshotFailed: 'E_SNAPSHOT_FAILED',
  /** game_frame：运行启动失败或提前退出 */
  GameFrameRunFailed: 'E_GAMEFRAME_RUN_FAILED',
  /** game_frame：游戏 capture 就绪信号超时（autoload 缺失 / headless spawn / 启动崩溃） */
  GameFrameNotReady: 'E_GAMEFRAME_NOT_READY',
  /** game_frame：捕获无有效图像（空图守卫命中） */
  GameFrameCaptureEmpty: 'E_GAMEFRAME_CAPTURE_EMPTY',
  /** godot-ai vendored 文档缺失或篇目不存在 */
  EditorDocsMissing: 'E_EDITOR_DOCS_MISSING',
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
