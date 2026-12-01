/**
 * gateway HTTP 入口：单一 Bun.serve 承载聚合工具面 + 审计 + /godot-ai/status。
 */

import { serveGatewayHttp } from './http/server'
import { buildRuntime } from './runtime'
import { logger } from './logger'

const runtime = buildRuntime()
const server = serveGatewayHttp(runtime)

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
