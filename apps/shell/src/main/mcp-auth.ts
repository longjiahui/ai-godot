/**
 * MCP 面鉴权模式解析（壳侧单点）：project.json 显式值 > env ANFOGAME_GATEWAY_MCP_AUTH > 内置默认。
 * 解析结果两处消费：launcher 行内开关位置（展示配置值）与 sidecar spawn（注入 env 生效值）。
 * 改设置只改 project.json，运行中的实例不受影响（spawn 期参数，下次启动生效）。
 *
 * 两侧口径必须一致：gateway 侧同名 env 由 apps/gateway/src/config.ts 解析（缺省同样 optional），
 * 壳始终注入「解析后的最终值」，gateway 的内置默认只在独立运行（不经壳）时生效。
 */

import { ServiceError } from './errors'
import type { McpAuthMode } from '../shared/ipc'

/** env 名（壳注入 sidecar + gateway 自解析共用；改此处须同步 apps/gateway/src/config.ts）。 */
export const MCP_AUTH_ENV = 'ANFOGAME_GATEWAY_MCP_AUTH'

/** 内置默认：免鉴权（未显式配置时 /mcp 免凭证接入；其余 HTTP 面恒 fail-closed）。 */
export const DEFAULT_MCP_AUTH: McpAuthMode = 'optional'

/** env 里的模式（未设 = null；非法值 fail-fast，不静默回落默认）。 */
export function envMcpAuth(env: NodeJS.ProcessEnv = process.env): McpAuthMode | null {
  const raw = env[MCP_AUTH_ENV]?.trim()
  if (raw === undefined || raw === '') return null
  if (raw === 'required' || raw === 'optional') return raw
  throw new ServiceError('E_MCP_AUTH_CONFIG', `${MCP_AUTH_ENV} 非法: ${raw}（须为 required|optional）`)
}

/** 生效模式解析：项目显式值 > env 默认 > 内置默认。 */
export function resolveMcpAuth(configured: McpAuthMode | null, env: NodeJS.ProcessEnv = process.env): McpAuthMode {
  if (configured !== null) return configured
  return envMcpAuth(env) ?? DEFAULT_MCP_AUTH
}
