/**
 * MCP 配置装载/合并/写回（chat agent 扩展）。
 * 配置文件与 @cline SDK settings 同构：`{ "mcpServers": { "<name>": transport } }`；
 * 条目校验 SSOT = SDK `parseMcpServerRegistration`（本地零复制 schema）。
 * 两层：项目 `<项目>/.anfogame/mcp.json` + 全局 `~/.anfogame/mcp.json`，同名 server 项目覆盖全局。
 * 错误语义：文件级 JSON/结构损坏 = E_CHAT_MCP_CONFIG fail-fast（message 带文件路径）；
 * 单条目损坏 = 隔离跳过并记入 invalid 清单（状态面对用户可见），不拖垮其余条目。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseMcpServerRegistration, type McpServerRegistration } from '@cline/sdk'
import { TOOL_NAMES } from '@anfogame/gateway/schema'
import { ServiceError } from '../errors'
import type { McpConfigLayer, McpServerEntryDto } from '../../shared/ipc'
/** 某层配置的装载结果：合法条目（SDK 解析后）+ 被隔离的坏条目（name → 错误消息）。 */
export interface LayerConfig {
  registrations: Record<string, McpServerRegistration>
  invalid: Record<string, string>
}

/** 配置文件路径单点：项目层随项目落 `.anfogame/`，全局层落 `~/.anfogame/`。 */
export function mcpConfigPath(layer: McpConfigLayer, projectPath: string, homeDir: string): string {
  return layer === 'project'
    ? path.join(projectPath, '.anfogame', 'mcp.json')
    : path.join(homeDir, '.anfogame', 'mcp.json')
}

function configError(filePath: string, detail: string): ServiceError {
  return new ServiceError('E_CHAT_MCP_CONFIG', `MCP 配置文件损坏: ${filePath}（${detail}）`)
}

/**
 * 装载单层配置。文件不存在 = 未配置（空，常态）；JSON/顶层结构损坏 fail-fast；
 * 条目级损坏逐条隔离（parseMcpServerRegistration 单条解析，坏条目进 invalid）。
 */
export function loadLayerConfig(filePath: string): LayerConfig {
  if (!existsSync(filePath)) return { registrations: {}, invalid: {} }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch (e) {
    throw configError(filePath, e instanceof Error ? e.message : String(e))
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw configError(filePath, '顶层必须是 JSON 对象')
  }
  const servers = (raw as Record<string, unknown>)['mcpServers']
  if (servers === undefined) return { registrations: {}, invalid: {} }
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    throw configError(filePath, 'mcpServers 必须是对象')
  }
  const registrations: Record<string, McpServerRegistration> = {}
  const invalid: Record<string, string> = {}
  for (const [name, value] of Object.entries(servers)) {
    try {
      registrations[name] = parseMcpServerRegistration(name, value)
    } catch (e) {
      invalid[name] = e instanceof Error ? e.message : String(e)
    }
  }
  return { registrations, invalid }
}

/** 合并两层为有效注册面（同名项目覆盖全局）。 */
export function mergeLayerConfigs(globalLayer: LayerConfig, projectLayer: LayerConfig): Record<string, McpServerRegistration> {
  return { ...globalLayer.registrations, ...projectLayer.registrations }
}

/** 有效面各名字的来源层（合法条目同名项目胜出；坏条目仅在不被合法条目覆盖时保留）。 */
export function effectiveSources(globalLayer: LayerConfig, projectLayer: LayerConfig): Record<string, McpConfigLayer> {
  const out: Record<string, McpConfigLayer> = {}
  for (const name of Object.keys(globalLayer.registrations)) out[name] = 'global'
  for (const name of Object.keys(globalLayer.invalid)) if (!(name in out)) out[name] = 'global'
  for (const name of Object.keys(projectLayer.registrations)) out[name] = 'project'
  for (const name of Object.keys(projectLayer.invalid)) if (!(name in out)) out[name] = 'project'
  return out
}

/** 有效面坏条目（两层 invalid 并集；仅出现在未被合法同名条目覆盖的名字上）。 */
export function effectiveInvalid(globalLayer: LayerConfig, projectLayer: LayerConfig): Record<string, string> {
  const out: Record<string, string> = { ...globalLayer.invalid }
  for (const [name, message] of Object.entries(projectLayer.invalid)) out[name] = message
  for (const name of Object.keys(projectLayer.registrations)) delete out[name]
  return out
}

/** 读取某层原始配置为条目面（设置对话框编辑数据源；坏条目丢弃不回显）。 */
export function readLayerEntries(filePath: string): Record<string, McpServerEntryDto> {
  const layer = loadLayerConfig(filePath)
  const out: Record<string, McpServerEntryDto> = {}
  for (const [name, reg] of Object.entries(layer.registrations)) {
    const entry = registrationToEntry(reg)
    if (entry !== null) out[name] = entry
  }
  return out
}

/** 原子写回某层配置（temp 文件 + 同目录 rename 替换；父目录自动创建）。 */
export function writeLayerConfig(filePath: string, entries: Record<string, McpServerEntryDto>): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ mcpServers: entries }, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

/** shared 扁平条目 → SDK 注册对象（机械映射单点）：`timeout`（Cline settings 键）→ 注册级 `timeoutSeconds`。 */
export function entryToRegistration(name: string, entry: McpServerEntryDto): McpServerRegistration {
  const { disabled, timeout, ...transportFields } = entry
  const transport =
    transportFields.type === 'stdio'
      ? {
          type: 'stdio' as const,
          command: transportFields.command,
          ...(transportFields.args !== undefined ? { args: transportFields.args } : {}),
          ...(transportFields.cwd !== undefined ? { cwd: transportFields.cwd } : {}),
          ...(transportFields.env !== undefined ? { env: transportFields.env } : {})
        }
      : {
          type: transportFields.type,
          url: transportFields.url,
          ...(transportFields.headers !== undefined ? { headers: transportFields.headers } : {})
        }
  return {
    name,
    transport,
    ...(disabled !== undefined ? { disabled } : {}),
    ...(timeout !== undefined ? { timeoutSeconds: timeout } : {})
  }
}

/** SDK 注册对象 → shared 扁平条目；未知 transport 返回 null（理论不可达：SDK 解析已挡）。
 * 注意：UI 只管理 transport 字段/disabled/timeout——手工写入的 metadata/oauth 等字段经 UI 重存会丢弃（不支持 OAuth 的边界）。 */
export function registrationToEntry(reg: McpServerRegistration): McpServerEntryDto | null {
  const t = reg.transport
  const base =
    t.type === 'stdio'
      ? {
          type: 'stdio' as const,
          command: t.command,
          ...(t.args !== undefined ? { args: t.args } : {}),
          ...(t.cwd !== undefined ? { cwd: t.cwd } : {}),
          ...(t.env !== undefined ? { env: t.env } : {})
        }
      : t.type === 'sse' || t.type === 'streamableHttp'
        ? {
            type: t.type,
            url: t.url,
            ...(t.headers !== undefined ? { headers: t.headers } : {})
          }
        : null
  if (base === null) return null
  return {
    ...base,
    ...(reg.disabled !== undefined ? { disabled: reg.disabled } : {}),
    ...(reg.timeoutSeconds !== undefined ? { timeout: reg.timeoutSeconds } : {})
  }
}

const SERVER_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/
/** 与 gateway 工具面 + load_skill 冲突的保留名（SSOT：gateway TOOL_NAMES）。 */
const RESERVED_NAMES: ReadonlySet<string> = new Set<string>([...TOOL_NAMES, 'load_skill'])

/**
 * 保存名校验：非空、字符集受限、不含 `__`（SDK MCP 工具命名分隔符 `{server}__{tool}`）、
 * 不与 gateway 工具面及 load_skill 重名（三层防线防工具名冲突）。
 */
export function assertValidServerName(name: string): void {
  if (!SERVER_NAME_PATTERN.test(name)) {
    throw new ServiceError('E_CHAT_MCP_CONFIG', `MCP server 名非法: "${name}"（仅限字母/数字/._-）`)
  }
  if (name.includes('__')) {
    throw new ServiceError('E_CHAT_MCP_CONFIG', `MCP server 名不允许包含 "__": "${name}"（与 MCP 工具命名分隔符冲突）`)
  }
  if (RESERVED_NAMES.has(name)) {
    throw new ServiceError('E_CHAT_MCP_CONFIG', `MCP server 名与内置工具冲突: "${name}"`)
  }
}
