/**
 * gateway HTTP 入口：单一 Bun.serve 承载聚合工具面 + 审计 + /godot-ai/status。
 * 绑定 127.0.0.1（loopback only，与上游 server 口径一致：远程驾驶者走 MCP stdio / 壳 IPC）。
 */

import { buildApp } from './http/app'
import { ErrorCode, GatewayError } from './errors'
import { buildRuntime } from './runtime'
import { logger } from './logger'

const runtime = buildRuntime()

let server: Bun.Server<undefined>
try {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: runtime.cfg.godotAiHttpPort,
    fetch: buildApp(runtime).fetch
  })
} catch (e) {
  const message = e instanceof Error ? e.message : String(e)
  throw new GatewayError(
    ErrorCode.PortOccupied,
    `gateway HTTP 端口 ${String(runtime.cfg.godotAiHttpPort)} 监听失败（被占用？）: ${message}。` +
      `该端口必须与插件 EditorSetting godot_ai/http_port 一致（默认 8000）。`
  )
}

logger.info('gateway http listening', { port: runtime.cfg.godotAiHttpPort, url: `http://127.0.0.1:${String(runtime.cfg.godotAiHttpPort)}` })

function shutdown(): void {
  logger.info('gateway shutting down')
  try {
    server.stop(true)
  } finally {
    runtime.close()
  }
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
