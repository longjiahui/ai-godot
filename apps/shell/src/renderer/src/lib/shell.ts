/**
 * 信封解包（renderer 信任边界）与业务错误类型：launcher / workspace 两页共用。
 */

/** 业务错误（信封 c≠0）：结构化分流，message 仅展示。 */
export class ShellError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ShellError'
  }
}

type Envelope<T> = { c: 0; data: T } | { c: string; data: null; message: string }

/** 信封解包（信任边界）：c≠0 抛 ShellError。 */
export async function callShell<T>(p: Promise<Envelope<T>>): Promise<T> {
  const env = await p
  if (env.c === 0) return env.data
  throw new ShellError(env.c, env.message)
}

export function isShellError(e: unknown): e is ShellError {
  return e instanceof ShellError
}

/** 首条消息截断标题（≤24 字符）。 */
export function titleFromText(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length <= 24 ? (compact === '' ? '新会话' : compact) : `${compact.slice(0, 24)}…`
}
