/**
 * gateway 聚合工具面 → Cline SDK createTool 定义。
 * 名称 / schema / 描述一律从 @anfogame/gateway/schema（SSOT）派生，本地零复制；
 * drift 由契约测试锁定（tests/gateway-tools.contract.test.ts）。
 * 执行体（executor）由 ChatService 注入：P0 为 stub，M3 实施接 gateway HTTP 面。
 */

import { createTool, type AgentTool } from '@cline/sdk'
import { z } from 'zod'
import { TOOL_DESCRIPTIONS, TOOL_NAMES, TOOL_SCHEMAS, type ToolName } from '@anfogame/gateway/schema'

/** gateway 工具执行通道：M3 接 HTTP 面（{c,data} 信封在此解包）。 */
export type GatewayToolExecutor = (name: ToolName, args: unknown) => Promise<unknown>

/** 构建全部 gateway 工具的 SDK 定义（schema 经 zod→JSON Schema 一次转换）。 */
export function buildGatewayTools(executor: GatewayToolExecutor): AgentTool[] {
  return TOOL_NAMES.map((name) =>
    createTool({
      name,
      description: TOOL_DESCRIPTIONS[name],
      // SDK 的 zod 重载绑定 zod@3 类型，与 workspace zod@4 不兼容——走 JSON Schema 重载；
      // 运行时校验仍由 gateway zod .strict() 面承担（结构化错误经信封回传）。
      inputSchema: z.toJSONSchema(TOOL_SCHEMAS[name]),
      execute: (input: unknown) => executor(name, input)
    })
  )
}
