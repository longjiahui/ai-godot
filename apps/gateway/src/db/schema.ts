/**
 * Drizzle schema：项目实体 / session 记账 / 工具调用审计（PLAN 机制 5、G3）。
 * 时间戳统一 ISO 文本（SQLite 直读可调试）；SSOT：本文件是唯一表定义。
 */

import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** 绝对路径；本表内唯一 */
  path: text('path').notNull().unique(),
  createdAt: text('created_at').notNull(),
  lastOpenedAt: text('last_opened_at').notNull()
})

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  /** 首个被操作的项目绑定时回填；连接级 session 可暂为 null */
  projectId: text('project_id'),
  /** 来源驾驶者：'mcp-stdio' | 'http' */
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
  ts: text('ts').notNull()
})

export type ProjectRow = typeof projects.$inferSelect
export type SessionRow = typeof sessions.$inferSelect
export type ToolCallRow = typeof toolCalls.$inferSelect
