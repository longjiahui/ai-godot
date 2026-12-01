/**
 * Runtime：gateway 全部单例的装配点（cfg/db/registry/supervisor/session）。
 * HTTP 与 MCP stdio 两个驾驶者入口共用同一 Runtime（工具面 SSOT）。
 */

import { mkdirSync } from 'node:fs'
import type { GatewayConfig } from './config'
import { loadConfig } from './config'
import { openDb, type GatewayDb } from './db/client'
import { beginSession, endSession, getProject, type ProjectRow } from './db/repos'
import { setLogLevel, logger } from './logger'
import { EditorSupervisor } from './editor/supervisor'
import { ToolRegistry, type ToolContext } from './tools/registry'
import { registerCoreTools } from './tools/definitions'
import { registerEditorTools } from './tools/editor'

export interface Runtime {
  cfg: GatewayConfig
  db: GatewayDb
  registry: ToolRegistry
  supervisor: EditorSupervisor
  /** 全局选中项目（壳经 PUT /selected-project 推送；内存态，gateway 重启丢失由壳重推）。projectId 缺省解析的事实源 */
  selectedProjectId: string | null
  getProject(projectId: string): ProjectRow | undefined
  beginSession(source: ToolContext['source'], agent: string | null): string
  endSession(sessionId: string): void
  toolContext(sessionId: string | null, source: ToolContext['source']): ToolContext
  close(): void
}

export function buildRuntime(cfgOverride?: Partial<GatewayConfig>): Runtime {
  const cfg = { ...loadConfig(), ...cfgOverride }
  setLogLevel(cfg.logLevel)
  const db = openDb(cfg.dbPath)
  // 默认项目根是 gateway 管理的状态目录：启动即建（显式绝对路径目标仍走严格父目录检查）
  mkdirSync(cfg.projectsRoot, { recursive: true })
  const registry = new ToolRegistry()
  const supervisor = new EditorSupervisor(cfg, db)

  const runtime: Runtime = {
    cfg,
    db,
    registry,
    supervisor,
    selectedProjectId: null,
    getProject: (projectId) => getProject(db, projectId),
    beginSession: (source, agent) => beginSession(db, source, agent).id,
    endSession: (sessionId) => endSession(db, sessionId),
    toolContext: (sessionId, source) => ({ cfg, db, sessionId, source, selectedProjectId: runtime.selectedProjectId }),
    close: () => {
      supervisor.dispose()
      db.close()
    }
  }

  registerCoreTools(registry)
  registerEditorTools(registry, runtime)

  logger.info('gateway runtime built', {
    db: cfg.dbPath,
    httpPort: cfg.godotAiHttpPort,
    wsPort: cfg.godotAiWsPort,
    httpTokenConfigured: cfg.httpToken !== null
  })

  return runtime
}
