/**
 * 主进程统一 logger（库代码禁 console，出口单点在这里）。
 * 等级由 env 控制；大文本截断防刷屏。
 */

type Level = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }

function resolveLevel(): Level {
  // env || default：容器/编排透传可选 env 未配置时是空串，须视为未设置
  const raw = process.env.ANFOGAME_LOG_LEVEL || 'info'
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw
  return 'info'
}

const MAX_LINE = 2000

function truncate(s: string): string {
  return s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)}…(truncated ${s.length - MAX_LINE})` : s
}

function fmt(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === 'string') return a
      try {
        return JSON.stringify(a)
      } catch {
        return String(a)
      }
    })
    .join(' ')
}

function emit(level: Level, min: number, sink: (...a: string[]) => void, ...args: unknown[]): void {
  if (LEVEL_ORDER[level] < min) return
  const line = truncate(fmt(args))
  const ts = new Date().toISOString()
  sink(`[anfogame:main ${ts}][${level}] ${line}`)
}

const min = LEVEL_ORDER[resolveLevel()]

export const logger = {
  debug: (...args: unknown[]) => emit('debug', min, console.log, ...args),
  info: (...args: unknown[]) => emit('info', min, console.log, ...args),
  warn: (...args: unknown[]) => emit('warn', min, console.warn, ...args),
  error: (...args: unknown[]) => emit('error', min, console.error, ...args)
}
