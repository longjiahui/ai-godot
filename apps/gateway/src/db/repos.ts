/**
 * 项目实体 / session / 审计的仓储层（Drizzle）。
 * 路径在本层统一 resolve 为绝对路径（SSOT：注册表里的 path 恒为规范绝对路径）。
 */

import { randomUUID } from 'node:crypto'
import { and, desc, eq, sql, type SQL } from 'drizzle-orm'
import path from 'node:path'
import type { GatewayDb } from './client'
import { ErrorCode, GatewayError } from '../errors'
import { projects, sessions, toolCalls, type ProjectRow, type SessionRow, type ToolCallRow } from './schema'

export type { ProjectRow, SessionRow, ToolCallRow } from './schema'

function nowIso(): string {
  return new Date().toISOString()
}

function resolvePath(p: string): string {
  return path.resolve(p)
}

export async function createProject(db: GatewayDb, input: { name: string; path: string }): Promise<ProjectRow> {
  const row = {
    id: randomUUID(),
    name: input.name,
    path: resolvePath(input.path),
    createdAt: nowIso(),
    lastOpenedAt: nowIso()
  }
  try {
    await db.orm.insert(projects).values(row)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.includes('UNIQUE')) {
      throw new GatewayError(ErrorCode.ProjectExists, `项目路径已注册: ${row.path}`)
    }
    throw e
  }
  return row
}

export function getProject(db: GatewayDb, id: string): ProjectRow {
  const row = db.orm.select().from(projects).where(eq(projects.id, id)).get()
  if (!row) throw new GatewayError(ErrorCode.ProjectNotFound, `项目不存在: ${id}`)
  return row
}

export function getProjectByPath(db: GatewayDb, pathValue: string): ProjectRow | undefined {
  return db.orm.select().from(projects).where(eq(projects.path, resolvePath(pathValue))).get()
}

export function listProjects(db: GatewayDb): ProjectRow[] {
  return db.orm.select().from(projects).orderBy(desc(projects.lastOpenedAt)).all()
}

export function touchProject(db: GatewayDb, id: string): void {
  db.orm.update(projects).set({ lastOpenedAt: nowIso() }).where(eq(projects.id, id)).run()
}

export function projectExistsAt(db: GatewayDb, pathValue: string): boolean {
  return getProjectByPath(db, pathValue) !== undefined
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
  if (!row) throw new GatewayError(ErrorCode.ProjectNotFound, `session 不存在: ${sessionId}`)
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
  return db.orm
    .select()
    .from(toolCalls)
    .where(where)
    .orderBy(desc(toolCalls.ts))
    .limit(q.limit)
    .offset(q.offset ?? 0)
    .all()
}

export function countCalls(db: GatewayDb, q: AuditQuery): number {
  const rows = queryCalls(db, { ...q, limit: 1_000_000, offset: 0 })
  return rows.length
}
