/**
 * MCP Server 工厂（工具面三面同源 SSOT）：stdio 入口（mcp.ts）与 HTTP /mcp 端点（http/app.ts）
 * 共用同一工具目录与调用管线，仅驾驶者标签（source）与 session 归属不同——
 * stdio = 连接级 session（连接 = 一个 session，EOF 即 endSession）；
 * HTTP /mcp = stateless 每请求独立实例、sessionId null（与 HTTP 面缺省 x-anfogame-session
 * 头同口径，不为每次请求制造 session 行）。
 * unauthenticated = 本次调用未带凭证（仅 /mcp 免鉴权模式可能为 true）→ 审计标注。
 * 工具结果信封与 HTTP 面同约定：{c:0,data} | {c:<code>,message}；失败另置 MCP isError。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Runtime } from './runtime'
import type { ToolContext } from './tools/registry'
import { toMcpContentBlocks } from './tools/image'

export function createMcpServer(
  runtime: Runtime,
  source: ToolContext['source'],
  sessionId: string | null,
  unauthenticated = false
): Server {
  const server = new Server({ name: 'anfogame-gateway', version: '0.1.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: runtime.registry.list() }
  })

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    const rec = await runtime.registry.execute(runtime.toolContext(sessionId, source, unauthenticated), name, args)
    // 与 HTTP 面同信封：{c:0,data} | {c:<code>,message}；失败另置 MCP isError。
    // 图像 lift（SSOT = tools/image.ts）：rec.data 含合法 image 载荷 → 追加 MCP image content
    // block（模型可见图像输入），文本块内载荷摘除 base64 防双份；不合法按纯文本回退（不静默）。
    const payload = rec.ok ? { c: 0, data: rec.data } : { c: rec.errorCode ?? 'E_INTERNAL', message: rec.errorMessage ?? 'unknown' }
    return {
      content: toMcpContentBlocks(JSON.stringify(payload), rec.ok ? rec.data : null),
      isError: !rec.ok
    }
  })

  return server
}
