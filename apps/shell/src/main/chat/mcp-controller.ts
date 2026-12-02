/**
 * chat agent 的 MCP 控制器：配置 → InMemoryMcpManager 连接（per-server 隔离）→ createMcpTools 工具桥接。
 * agent 生命周期级：ensureConnected 由 ensureAgent（首次 send）与 chat:mcp-servers（设置对话框）
 * 共享同一单飞；重建 = dispose 旧 manager（SDK 负责终止其 spawn 的 stdio 子进程）+ 下次访问新建。
 * 隔离语义：单 server 连接失败仅记 error 状态并跳过其工具，其余 server 照常（外部依赖天然可能挂，
 * 状态面对用户可见，不静默吞）。
 */

import {
  createDefaultMcpServerClientFactory,
  createMcpTools,
  InMemoryMcpManager,
  type AgentTool,
  type McpManager,
  type McpServerClientFactory,
  type McpServerRegistration
} from '@cline/sdk'
import { logger } from '../logger'
import type { McpConfigLayer, McpServerView } from '../../shared/ipc'
import {
  effectiveInvalid,
  effectiveSources,
  loadLayerConfig,
  mcpConfigPath,
  mergeLayerConfigs,
  type LayerConfig
} from './mcp-config'

/** MCP 工具单次调用超时（createMcpTools 桥接面）。 */
const MCP_TOOL_TIMEOUT_MS = 30_000

/** 单 server 运行态（控制器自己的投影单源，manager 内部状态不外泄）。 */
interface ServerRuntimeStatus {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  toolCount: number
  lastError: string | null
}

export interface McpControllerOptions {
  /** 有效注册面（两层合并后） */
  registrations: Record<string, McpServerRegistration>
  /** 名字 → 来源层 */
  sources: Record<string, McpConfigLayer>
  /** 有效面坏条目（隔离跳过；状态面以 error 行可见） */
  invalid: Record<string, string>
  /** 注入 client factory（测试用 fake）；缺省 = SDK 默认实现（stdio/SSE/streamableHttp） */
  clientFactory?: McpServerClientFactory
}

export class McpController {
  private readonly manager: McpManager
  private readonly statuses = new Map<string, ServerRuntimeStatus>()
  private connectPromise: Promise<void> | null = null
  private tools: AgentTool[] = []

  constructor(private readonly options: McpControllerOptions) {
    this.manager = new InMemoryMcpManager({
      clientFactory: options.clientFactory ?? createDefaultMcpServerClientFactory()
    })
    for (const name of Object.keys(options.registrations)) {
      this.statuses.set(name, { status: 'disconnected', toolCount: 0, lastError: null })
    }
  }

  /** 单飞连接全部 enabled server（ensureAgent 与状态查询共享同一进行中 promise）。 */
  ensureConnected(): Promise<void> {
    if (this.connectPromise === null) {
      this.connectPromise = this.connectAll().finally(() => {
        this.connectPromise = null
      })
    }
    return this.connectPromise
  }

  private async connectAll(): Promise<void> {
    const entries = Object.entries(this.options.registrations).filter(([, reg]) => reg.disabled !== true)
    await Promise.all(entries.map(([name, reg]) => this.connectOne(name, reg)))
  }

  private async connectOne(name: string, reg: McpServerRegistration): Promise<void> {
    const st = this.statuses.get(name)
    if (st === undefined || st.status === 'connected' || st.status === 'connecting') return
    st.status = 'connecting'
    st.lastError = null
    try {
      await this.manager.registerServer(reg)
      // registerServer 的连接时机（急切/惰性）以实测为准：经 listServers 校验连接语义，未连接则显式补连（幂等）
      const snap = this.manager.listServers().find((s) => s.name === name)
      if (snap === undefined || snap.status !== 'connected') {
        await this.manager.connectServer(name)
      }
      const tools = await createMcpTools({ serverName: name, provider: this.manager, timeoutMs: MCP_TOOL_TIMEOUT_MS })
      this.tools = [...this.tools.filter((t) => !t.name.startsWith(`${name}__`)), ...tools]
      st.status = 'connected'
      st.toolCount = tools.length
      logger.info('mcp server connected', { name, tools: tools.length })
    } catch (e) {
      // per-item 隔离：单 server 失败不中断其余，也不产生部分工具残留
      this.tools = this.tools.filter((t) => !t.name.startsWith(`${name}__`))
      st.status = 'error'
      st.toolCount = 0
      st.lastError = e instanceof Error ? e.message : String(e)
      logger.warn('mcp server connect failed（隔离跳过）', { name, error: st.lastError })
    }
  }

  /** 当前可用 MCP 工具面（仅 connected server 的工具）。 */
  getTools(): AgentTool[] {
    return [...this.tools]
  }

  /** 有效面视图（合并配置 × 运行态；坏条目以 transportType=invalid 的 error 行可见）。 */
  statusViews(): McpServerView[] {
    const views: McpServerView[] = Object.entries(this.options.registrations).map(([name, reg]) => {
      const st = this.statuses.get(name)
      return {
        name,
        source: this.options.sources[name] ?? 'project',
        transportType: reg.transport.type,
        disabled: reg.disabled === true,
        status: st?.status ?? 'disconnected',
        toolCount: st?.toolCount ?? 0,
        lastError: st?.lastError ?? null
      }
    })
    for (const [name, message] of Object.entries(this.options.invalid)) {
      views.push({
        name,
        source: this.options.sources[name] ?? 'project',
        transportType: 'invalid',
        disabled: false,
        status: 'error',
        toolCount: 0,
        lastError: message
      })
    }
    return views
  }

  /** 释放（ChatService 重建/退出时调用）：SDK dispose 终止其 spawn 的 stdio 子进程（R6）。 */
  async dispose(): Promise<void> {
    try {
      await this.manager.dispose()
    } catch (e) {
      logger.warn('mcp manager dispose failed', { error: e instanceof Error ? e.message : String(e) })
    }
  }
}

/** 从两层配置构建控制器（装载 + 合并 + 来源解析单点；配置文件损坏时抛 E_CHAT_MCP_CONFIG）。 */
export function buildMcpController(projectPath: string, homeDir: string, clientFactory?: McpServerClientFactory): McpController {
  const globalLayer: LayerConfig = loadLayerConfig(mcpConfigPath('global', projectPath, homeDir))
  const projectLayer: LayerConfig = loadLayerConfig(mcpConfigPath('project', projectPath, homeDir))
  return new McpController({
    registrations: mergeLayerConfigs(globalLayer, projectLayer),
    sources: effectiveSources(globalLayer, projectLayer),
    invalid: effectiveInvalid(globalLayer, projectLayer),
    ...(clientFactory !== undefined ? { clientFactory } : {})
  })
}
