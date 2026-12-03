/**
 * MCP Server 工厂（工具面三面同源 SSOT）：stdio 入口（mcp.ts）与 HTTP /mcp 端点（http/app.ts）
 * 共用同一工具目录与调用管线，仅驾驶者标签（source）与 session 归属不同——
 * stdio = 连接级 session（连接 = 一个 session，EOF 即 endSession）；
 * HTTP /mcp = stateless 每请求独立实例、sessionId null（与 HTTP 面缺省 x-anfogame-session
 * 头同口径，不为每次请求制造 session 行）。
 * 工具结果信封与 HTTP 面同约定：{c:0,data} | {c:<code>,message}；失败另置 MCP isError。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Runtime } from './runtime'
import type { ToolContext } from './tools/registry'

export function createMcpServer(runtime: Runtime, source: ToolContext['source'], sessionId: string | null): Server {
  const server = new Server({ name: 'anfogame-gateway', version: '0.1.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: runtime.registry.list() }
  })

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    const rec = await runtime.registry.execute(runtime.toolContext(sessionId, source), name, args)
    // 与 HTTP 面同信封：{c:0,data} | {c:<code>,message}；失败另置 MCP isError
    const payload = rec.ok ? { c: 0, data: rec.data } : { c: rec.errorCode ?? 'E_INTERNAL', message: rec.errorMessage ?? 'unknown' }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: !rec.ok
    }
  })

  return server
}
