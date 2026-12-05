/**
 * Runtime：gateway 全部单例的装配点（cfg/db/registry/supervisor/session）。
 * HTTP 与 MCP stdio 两个驾驶者入口共用同一 Runtime（工具面 SSOT）。
 */

import type { GatewayConfig } from './config'
import { loadConfig } from './config'
import { openDb, type GatewayDb } from './db/client'
import { beginSession, endSession } from './db/repos'
import { setLogLevel, logger } from './logger'
import { EditorSupervisor } from './editor/supervisor'
import { ToolRegistry, type ToolContext } from './tools/registry'
import { registerCoreTools } from './tools/definitions'
import { registerEditorTools } from './tools/editor'
import { registerGameFrameTool } from './tools/gameframe'
import { registerSand3dTools } from './tools/sand3d'
import { registerSnapshotTools } from './tools/snapshot'

/** boot 绑定项目（gateway 单项目实例的最小项目面）。 */
export interface ActiveProject {
  id: string
  path: string
}

export interface Runtime {
  cfg: GatewayConfig
  db: GatewayDb
  registry: ToolRegistry
  supervisor: EditorSupervisor
  /** boot 绑定项目（env 注入；全部工具与会话记账归属它） */
  activeProject: ActiveProject
  beginSession(source: ToolContext['source'], agent: string | null): string
  endSession(sessionId: string): void
  toolContext(sessionId: string | null, source: ToolContext['source'], unauthenticated?: boolean): ToolContext
  close(): void
}

export function buildRuntime(cfgOverride?: Partial<GatewayConfig>): Runtime {
  const cfg = { ...loadConfig(), ...cfgOverride }
  setLogLevel(cfg.logLevel)
  const db = openDb(cfg.dbPath)
  const registry = new ToolRegistry()
  const supervisor = new EditorSupervisor(cfg)
  const activeProject: ActiveProject = { id: cfg.activeProjectId, path: cfg.activeProjectPath }

  const runtime: Runtime = {
    cfg,
    db,
    registry,
    supervisor,
    activeProject,
    beginSession: (source, agent) => beginSession(db, source, agent).id,
    endSession: (sessionId) => endSession(db, sessionId),
    toolContext: (sessionId, source, unauthenticated = false) => ({
      cfg,
      db,
      sessionId,
      source,
      unauthenticated,
      activeProject
    }),
    close: () => {
      supervisor.dispose()
      db.close()
    }
  }

  registerCoreTools(registry)
  registerEditorTools(registry, runtime)
  registerSand3dTools(registry)
  registerSnapshotTools(registry)
  registerGameFrameTool(registry, runtime)

  logger.info('gateway runtime built', {
    db: cfg.dbPath,
    httpPort: cfg.godotAiHttpPort,
    wsPort: cfg.godotAiWsPort,
    httpTokenConfigured: cfg.httpToken !== null
  })

  return runtime
}
