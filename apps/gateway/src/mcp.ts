/**
 * MCP stdio 入口：外部编码 agent 的聚合工具面（PLAN「TS MCP 面 / 聚合 MCP」）。
 * 工具目录与调用管线 = mcp-server.ts 工厂（stdio / HTTP /mcp 三面同源 SSOT）；
 * 连接级 session 记账（G3）。
 * MCP 模式同样监听插件发现 HTTP 端口（serveGatewayHttp）：editor_start 后插件
 * 探活 /godot-ai/status 才拨 WS，不开会被插件误判端口被占（M2 实测教训）。
 * 前代教训：stdin EOF 后必须显式 shutdown（fs.watch 句柄会阻止自然退出）。
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { serveGatewayHttp } from './http/server'
import { buildRuntime } from './runtime'
import { createMcpServer } from './mcp-server'
import { logger } from './logger'

const runtime = buildRuntime()
const httpServer = serveGatewayHttp(runtime)
const sessionId = runtime.beginSession('mcp-stdio', null)
logger.info('mcp stdio session started', { sessionId })

const server = createMcpServer(runtime, 'mcp-stdio', sessionId)

async function main(): Promise<void> {
  await server.connect(new StdioServerTransport())
  logger.info('mcp stdio connected')

  const shutdown = (): void => {
    logger.info('mcp stdio shutdown')
    runtime.endSession(sessionId)
    runtime.close()
    httpServer.stop(true)
    process.exit(0)
  }
  // 前代 M1 教训：EOF 后不退出会因句柄活跃而挂死
  process.stdin.on('end', shutdown)
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  server.onclose = () => {
    runtime.endSession(sessionId)
  }
}

void main().catch((e) => {
  logger.error('mcp stdio fatal', e instanceof Error ? e.stack : String(e))
  runtime.endSession(sessionId)
  runtime.close()
  process.exit(1)
})
