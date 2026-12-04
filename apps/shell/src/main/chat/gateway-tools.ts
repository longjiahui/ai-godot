/**
 * gateway 聚合工具面 → Cline SDK createTool 定义。
 * 名称 / schema / 描述一律从 @anfogame/gateway/schema（SSOT）派生，本地零复制；
 * drift 由契约测试锁定（tests/gateway-tools.contract.test.ts）。
 * 执行体（executor）由 ChatService 注入：GatewayClient.callTool 承担 HTTP 出站 +
 * {c,data} 信封解包，结构化错误以 isError 工具结果回传模型（run 不因单次失败中断）。
 * gateway 是项目配套（boot 绑定单项目）：工具面无 projectId 入参，作用域由 gateway 绑定承担。
 */

import { createTool, type AgentTool } from '@cline/sdk'
import { z } from 'zod'
import { TOOL_DESCRIPTIONS, TOOL_NAMES, TOOL_SCHEMAS, type ToolName } from '@anfogame/gateway/schema'
import { toChatToolParts } from '@anfogame/gateway/image'
import type { ToolOutcome } from '../gateway/client'

/**
 * gateway 工具执行通道：结构化 outcome（业务/传输错误都不抛），
 * 由 gateway-tools 包装为 SDK 的 isError 工具结果，模型可感知并自纠。
 */
export type GatewayToolExecutor = (name: ToolName, args: unknown) => Promise<ToolOutcome>

/**
 * 构建全部 gateway 工具的 SDK 定义（schema 经 zod→JSON Schema 一次转换）。
 * 图像交付（SSOT = @anfogame/gateway/image）：结果含合法 image 载荷 → execute 返回
 * Cline SDK Form A parts 数组（[{type:'text'},{type:'image',data,mediaType}]），模型可见图像；
 * isError 结果不夹图（SDK 对 isError 不做图像提取，夹图会整包退化为文本）。
 */
export function buildGatewayTools(executor: GatewayToolExecutor): AgentTool[] {
  return TOOL_NAMES.map((name) =>
    createTool({
      name,
      description: TOOL_DESCRIPTIONS[name],
      // SDK 的 zod 重载绑定 zod@3 类型，与 workspace zod@4 不兼容——走 JSON Schema 重载；
      // 运行时校验仍由 gateway zod .strict() 面承担（结构化错误经信封回传）。
      inputSchema: z.toJSONSchema(TOOL_SCHEMAS[name]),
      execute: async (input: unknown) => {
        const outcome = await executor(name, input)
        if (outcome.ok) {
          const parts = toChatToolParts(outcome.data)
          if (parts !== null) return parts
          return { output: outcome.data }
        }
        return {
          output: { code: outcome.errorCode ?? 'E_GATEWAY_UNREACHABLE', message: outcome.errorMessage ?? 'gateway 工具调用失败' },
          isError: true
        }
      }
    })
  )
}
