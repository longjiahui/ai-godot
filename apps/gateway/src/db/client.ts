/**
 * SQLite（bun:sqlite）+ Drizzle 启动与 DDL 引导。
 * 迁移策略：M1 单次建表（CREATE TABLE IF NOT EXISTS），无版本化迁移——
 * 尚无既有部署，破坏性变更直接改 DDL（AGENTS 式 1.0 前语义）。
 * 例外（免鉴权审计标注）：tool_calls.unauthenticated 为后加列，既有 per-project gateway.db
 * 不会自动长出 → 启动时幂等补列（见 ensureUnauthenticatedColumn）。
 */

import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const DDL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  source TEXT NOT NULL,
  agent TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  result_json TEXT,
  ok INTEGER NOT NULL,
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER NOT NULL,
  unauthenticated INTEGER NOT NULL DEFAULT 0,
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_ts ON tool_calls (ts);
CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls (session_id);
CREATE INDEX IF NOT EXISTS idx_tool_calls_tool ON tool_calls (tool);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions (project_id);
CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  snapshot TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_chat_threads_updated ON chat_threads (updated_at);
CREATE INDEX IF NOT EXISTS idx_chat_threads_project ON chat_threads (project_id);
`

export interface GatewayDb {
  raw: Database
  orm: ReturnType<typeof drizzle>
  close(): void
}

/**
 * 幂等补列：既有 per-project gateway.db 早于本列（CREATE TABLE IF NOT EXISTS 不会改既有表）。
 * SQLite ADD COLUMN 幂等靠捕获「duplicate column」；其余错误 fail-fast（不静默留半截 schema）。
 */
function ensureUnauthenticatedColumn(raw: Database): void {
  try {
    raw.exec('ALTER TABLE tool_calls ADD COLUMN unauthenticated INTEGER NOT NULL DEFAULT 0')
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (!message.includes('duplicate column name')) {
      throw new Error(`tool_calls 迁移失败（补 unauthenticated 列）: ${message}`)
    }
  }
}

export function openDb(dbPath: string): GatewayDb {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const raw = new Database(dbPath)
  raw.exec('PRAGMA journal_mode = WAL;')
  raw.exec('PRAGMA foreign_keys = ON;')
  raw.exec(DDL)
  ensureUnauthenticatedColumn(raw)
  return { raw, orm: drizzle(raw), close: () => raw.close() }
}
