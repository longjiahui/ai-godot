/**
 * gateway 结构化日志（JSON lines → stderr）。
 * 必须走 stderr：stdout 是 MCP stdio 协议通道，任何日志不得污染（前代 M1 教训同源）。
 */

type Level = 'debug' | 'info' | 'warn' | 'error'

const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 }

let minLevel: Level = 'info'

export function setLogLevel(level: Level): void {
  minLevel = level
}

function write(level: Level, message: string, data?: unknown): void {
  if (ORDER[level] < ORDER[minLevel]) return
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...(data !== undefined ? { data } : {})
  })
  process.stderr.write(line + '\n')
}

export const logger = {
  debug: (message: string, data?: unknown) => write('debug', message, data),
  info: (message: string, data?: unknown) => write('info', message, data),
  warn: (message: string, data?: unknown) => write('warn', message, data),
  error: (message: string, data?: unknown) => write('error', message, data)
}
