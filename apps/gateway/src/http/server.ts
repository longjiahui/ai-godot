/**
 * gateway HTTP 面监听（两个入口共用，SSOT）：
 * HTTP 入口（index.ts）与 MCP stdio 入口（mcp.ts）都必须监听插件发现端口——
 * capability record 指向 http_port，editor_start 后插件探活 /godot-ai/status
 * 才会拨 WS；MCP 模式不开 HTTP 面会让插件误判端口被占而永不拨入（M2 实测教训）。
 * 绑定 127.0.0.1（loopback only，与上游 server 口径一致：远程驾驶者走 MCP stdio / 壳 IPC）。
 */

import { buildApp } from './app'
import { ErrorCode, GatewayError } from '../errors'
import type { Runtime } from '../runtime'
import { logger } from '../logger'

export function serveGatewayHttp(runtime: Runtime): Bun.Server<undefined> {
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
  return server
}
