/**
 * MCP stdio 入口：外部编码 agent 的聚合工具面（PLAN「TS MCP 面 / 聚合 MCP」）。
 * 工具目录与 HTTP 面同源（registry SSOT）；连接级 session 记账（G3）。
 * MCP 模式同样监听插件发现 HTTP 端口（serveGatewayHttp）：editor_start 后插件
 * 探活 /godot-ai/status 才拨 WS，不开会被插件误判端口被占（M2 实测教训）。
 * 前代教训：stdin EOF 后必须显式 shutdown（fs.watch 句柄会阻止自然退出）。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { serveGatewayHttp } from './http/server'
import { buildRuntime } from './runtime'
import { logger } from './logger'

const runtime = buildRuntime()
const httpServer = serveGatewayHttp(runtime)
const sessionId = runtime.beginSession('mcp-stdio', null)
logger.info('mcp stdio session started', { sessionId })

const server = new Server({ name: 'anfogame-gateway', version: '0.1.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: runtime.registry.list() }
})

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params
  const rec = await runtime.registry.execute(runtime.toolContext(sessionId, 'mcp-stdio'), name, args)
  // 与 HTTP 面同信封：{c:0,data} | {c:<code>,message}；失败另置 MCP isError
  const payload = rec.ok ? { c: 0, data: rec.data } : { c: rec.errorCode ?? 'E_INTERNAL', message: rec.errorMessage ?? 'unknown' }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: !rec.ok
  }
})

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
