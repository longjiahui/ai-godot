/**
 * Drizzle schema：session 记账 / 工具调用审计 / 壳内 chat 会话（PLAN 机制 5、G3）。
 * 时间戳统一 ISO 文本（SQLite 直读可调试）；SSOT：本文件是唯一表定义。
 * 项目注册表不在此库：项目即目录（元数据 = <项目>/.anfogame/project.json，壳 manager 页维护），
 * 本库随项目配套落在 <项目>/.anfogame/gateway.db；sessions.project_id 为文本 id（无跨库 FK）。
 */

import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  /** 首个被操作的项目绑定时回填；连接级 session 可暂为 null */
  projectId: text('project_id'),
  /** 来源驾驶者：'mcp-stdio' | 'mcp-http' | 'http' */
  source: text('source').notNull(),
  /** 客户端自报标识（MCP clientInfo.name / HTTP header），可空 */
  agent: text('agent'),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at')
})

/** 审计：只记录不拦截（PLAN「只读审计」）；即 tool_calls 账本。 */
export const toolCalls = sqliteTable('tool_calls', {
  id: text('id').primaryKey(),
  sessionId: text('session_id'),
  tool: text('tool').notNull(),
  /** 入参 JSON（截断上限 4KB） */
  argsJson: text('args_json').notNull(),
  /** 结果 JSON（截断上限 8KB）；失败为 null */
  resultJson: text('result_json'),
  ok: integer('ok', { mode: 'boolean' }).notNull(),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  durationMs: integer('duration_ms').notNull(),
  /** 本次调用未带凭证（/mcp 免鉴权模式）——事后可分辨免凭证调用 */
  unauthenticated: integer('unauthenticated', { mode: 'boolean' }).notNull().default(false),
  ts: text('ts').notNull()
})

/**
 * 壳内 chat 会话（M3）：thread 元数据 + agent 快照（SSOT 落 gateway SQLite，
 * 不用 ClineCore 双库）。一个 thread 1:1 一个 gateway session（记账归属）；
 * snapshot 为 AgentRuntimeStateSnapshot 全量 JSON（每次 run 终态整体覆盖，自收敛）。
 */
export const chatThreads = sqliteTable('chat_threads', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  /** 所属项目（恒绑定；侧栏按项目分组与 reload 的事实源） */
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  /** AgentRuntimeStateSnapshot JSON 文本；无 run 过为 null */
  snapshot: text('snapshot'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  /** 归档时间（软删标记；null = 活跃）。列表默认过滤；硬删除走 DELETE */
  archivedAt: text('archived_at')
})

export type SessionRow = typeof sessions.$inferSelect
export type ToolCallRow = typeof toolCalls.$inferSelect
export type ChatThreadRow = typeof chatThreads.$inferSelect
