/**
 * session 记账 / chat threads / 审计仓储层（Drizzle）。
 * 项目注册表不在此库：项目即目录（元数据 = <项目>/.anfogame/project.json，壳 manager 页维护）；
 * 本库随项目配套落在 <项目>/.anfogame/gateway.db；sessions.project_id 为文本 id（无跨库 FK）。
 */

import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm'
import type { GatewayDb } from './client'
import { ErrorCode, GatewayError } from '../errors'
import { chatThreads, sessions, toolCalls, type ChatThreadRow, type SessionRow, type ToolCallRow } from './schema'

export type { ChatThreadRow, SessionRow, ToolCallRow } from './schema'

function nowIso(): string {
  return new Date().toISOString()
}

// ---- sessions ----

export function beginSession(db: GatewayDb, source: string, agent: string | null): SessionRow {
  const row = { id: randomUUID(), projectId: null, source, agent, startedAt: nowIso(), endedAt: null }
  db.orm.insert(sessions).values(row).run()
  return row
}

export function getSession(db: GatewayDb, id: string): SessionRow | undefined {
  return db.orm.select().from(sessions).where(eq(sessions.id, id)).get()
}

/** 连接内首个项目操作时绑定（一次即可，后续忽略）。 */
export function bindSessionProject(db: GatewayDb, sessionId: string, projectId: string): void {
  const row = db.orm.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row) throw new GatewayError(ErrorCode.BadRequest, `session 不存在: ${sessionId}`)
  if (row.projectId === null) {
    db.orm.update(sessions).set({ projectId }).where(eq(sessions.id, sessionId)).run()
  }
}

export function endSession(db: GatewayDb, sessionId: string): void {
  db.orm.update(sessions).set({ endedAt: nowIso() }).where(eq(sessions.id, sessionId)).run()
}

export function listSessions(db: GatewayDb, limit: number): SessionRow[] {
  return db.orm.select().from(sessions).orderBy(desc(sessions.startedAt)).limit(limit).all()
}

// ---- chat threads（壳内 chat 会话，恒项目绑定）----

export interface ChatThreadInput {
  title: string
  /** 1:1 gateway session（记账归属）；调用方先 beginSession 再传 id */
  sessionId: string
  /** 所属项目（必填；创建时校验存在且未归档） */
  projectId: string
}

export function createChatThread(db: GatewayDb, input: ChatThreadInput): ChatThreadRow {
  const now = nowIso()
  const row: ChatThreadRow = {
    id: randomUUID(),
    sessionId: input.sessionId,
    projectId: input.projectId,
    title: input.title,
    snapshot: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null
  }
  db.orm.insert(chatThreads).values(row).run()
  return row
}

export function getChatThread(db: GatewayDb, id: string): ChatThreadRow {
  const row = db.orm.select().from(chatThreads).where(eq(chatThreads.id, id)).get()
  if (!row) throw new GatewayError(ErrorCode.ChatThreadNotFound, `chat 会话不存在: ${id}`)
  return row
}

export function listChatThreads(db: GatewayDb, opts?: { includeArchived?: boolean }): ChatThreadRow[] {
  // boot 绑定：本库即当前项目配套库，列表天然单项目；仅归档过滤可调
  const where = opts?.includeArchived === true ? undefined : isNull(chatThreads.archivedAt)
  return db.orm
    .select()
    .from(chatThreads)
    .where(where)
    .orderBy(desc(chatThreads.updatedAt))
    .all()
}

/** 覆盖式保存全量快照（每次 run 终态整体覆盖，自收敛）。 */
export function saveChatThreadSnapshot(db: GatewayDb, id: string, snapshot: string | null): ChatThreadRow {
  getChatThread(db, id)
  db.orm.update(chatThreads).set({ snapshot, updatedAt: nowIso() }).where(eq(chatThreads.id, id)).run()
  return getChatThread(db, id)
}

/** PATCH 语义：title / archive 至少生效一项；archive=true 置 archived_at（幂等）。 */
export function patchChatThread(
  db: GatewayDb,
  id: string,
  patch: { title?: string; archive?: boolean }
): ChatThreadRow {
  getChatThread(db, id)
  const set: Partial<ChatThreadRow> = { updatedAt: nowIso() }
  if (patch.title !== undefined && patch.title !== '') set.title = patch.title
  if (patch.archive === true) set.archivedAt = nowIso()
  db.orm.update(chatThreads).set(set).where(eq(chatThreads.id, id)).run()
  return getChatThread(db, id)
}

export function deleteChatThread(db: GatewayDb, id: string): void {
  getChatThread(db, id)
  db.orm.delete(chatThreads).where(eq(chatThreads.id, id)).run()
}

// ---- audit（tool_calls）----

export interface AuditInput {
  sessionId: string | null
  tool: string
  argsJson: string
  resultJson: string | null
  ok: boolean
  errorCode: string | null
  errorMessage: string | null
  durationMs: number
  /** 本次调用未带凭证（仅 /mcp 免鉴权模式为 true）——事后可分辨免凭证调用 */
  unauthenticated: boolean
}

export function recordCall(db: GatewayDb, input: AuditInput): ToolCallRow {
  const row = { id: randomUUID(), ts: nowIso(), ...input }
  db.orm.insert(toolCalls).values(row).run()
  return row
}

export interface AuditQuery {
  tool?: string
  sessionId?: string
  projectId?: string
  ok?: boolean
  limit: number
  offset?: number
}

export function queryCalls(db: GatewayDb, q: AuditQuery): ToolCallRow[] {
  const conds: SQL[] = []
  if (q.tool !== undefined) conds.push(eq(toolCalls.tool, q.tool))
  if (q.sessionId !== undefined) conds.push(eq(toolCalls.sessionId, q.sessionId))
  if (q.projectId !== undefined) conds.push(sql`${toolCalls.sessionId} IN (SELECT id FROM sessions WHERE project_id = ${q.projectId})`)
  if (q.ok !== undefined) conds.push(eq(toolCalls.ok, q.ok))
  const where = conds.length > 0 ? and(...conds) : undefined
  // id 作次级排序：分页稳定不重不漏（ts 同秒多条时顺序确定）
  return db.orm
    .select()
    .from(toolCalls)
    .where(where)
    .orderBy(desc(toolCalls.ts), desc(toolCalls.id))
    .limit(q.limit)
    .offset(q.offset ?? 0)
    .all()
}
