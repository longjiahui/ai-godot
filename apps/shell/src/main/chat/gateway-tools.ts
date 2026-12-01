/**
 * gateway 聚合工具面 → Cline SDK createTool 定义。
 * 名称 / schema / 描述一律从 @anfogame/gateway/schema（SSOT）派生，本地零复制；
 * drift 由契约测试锁定（tests/gateway-tools.contract.test.ts）。
 * 执行体（executor）由 ChatService 注入：GatewayClient.callTool 承担 HTTP 出站 +
 * {c,data} 信封解包，结构化错误以 isError 工具结果回传模型（run 不因单次失败中断）。
 * 项目作用域工具（editor_start/test_run）：agent 面入参剥掉 projectId（模型无需感知项目 id），
 * 真实调用时由 ChatService 按「会话绑定项目」经 withProjectScope 注入。
 */

import { createTool, type AgentTool } from '@cline/sdk'
import { z } from 'zod'
import { TOOL_DESCRIPTIONS, TOOL_NAMES, TOOL_SCHEMAS, type ToolName } from '@anfogame/gateway/schema'
import type { ToolOutcome } from '../gateway/client'

/** 项目作用域工具：projectId 由壳注入（缺省=会话绑定项目；gateway 侧再缺省=全局选中）。 */
const PROJECT_SCOPED_TOOLS: ReadonlySet<string> = new Set(['editor_start', 'test_run'])

/**
 * gateway 工具执行通道：结构化 outcome（业务/传输错误都不抛），
 * 由 gateway-tools 包装为 SDK 的 isError 工具结果，模型可感知并自纠。
 */
export type GatewayToolExecutor = (name: ToolName, args: unknown) => Promise<ToolOutcome>

/** agent 面入参 schema：项目作用域工具剥掉 projectId 字段（SSOT 派生，非本地复制）。 */
function agentInputSchema(name: ToolName): z.ZodType {
  const schema = TOOL_SCHEMAS[name]
  if (PROJECT_SCOPED_TOOLS.has(name) && schema instanceof z.ZodObject && 'projectId' in schema.shape) {
    return schema.omit({ projectId: true })
  }
  return schema
}

/** 构建全部 gateway 工具的 SDK 定义（schema 经 zod→JSON Schema 一次转换）。 */
export function buildGatewayTools(executor: GatewayToolExecutor): AgentTool[] {
  return TOOL_NAMES.map((name) =>
    createTool({
      name,
      description: TOOL_DESCRIPTIONS[name],
      // SDK 的 zod 重载绑定 zod@3 类型，与 workspace zod@4 不兼容——走 JSON Schema 重载；
      // 运行时校验仍由 gateway zod .strict() 面承担（结构化错误经信封回传）。
      inputSchema: z.toJSONSchema(agentInputSchema(name)),
      execute: async (input: unknown) => {
        const outcome = await executor(name, input)
        if (outcome.ok) return { output: outcome.data }
        return {
          output: { code: outcome.errorCode ?? 'E_GATEWAY_UNREACHABLE', message: outcome.errorMessage ?? 'gateway 工具调用失败' },
          isError: true
        }
      }
    })
  )
}

/**
 * 项目作用域注入（ChatService executor 专用）：目标工具且模型未显式给 projectId 时，
 * 回填会话绑定项目 id。会话无绑定项目（null）→ 原样透传（gateway 侧缺省解析兜底并给
 * E_PROJECT_NOT_SELECTED / 会话绑定双保险）。
 */
export function withProjectScope(name: ToolName, args: unknown, projectId: string | null): unknown {
  if (!PROJECT_SCOPED_TOOLS.has(name)) return args
  if (projectId === null) return args
  const rec = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  if (typeof rec['projectId'] === 'string' && rec['projectId'] !== '') return args
  return { ...rec, projectId }
}
