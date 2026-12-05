import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db/client'
import { beginSession, queryCalls, recordCall } from '../src/db/repos'
import { ToolRegistry } from '../src/tools/registry'
import { z } from 'zod'
import { ErrorCode, GatewayError } from '../src/errors'
import type { GatewayConfig } from '../src/config'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-gw-test-'))
afterAll(() => {
  // Windows：WAL 句柄释放有延迟，重试清理；彻底失败留痕（OS 临时目录兜底但不静默）
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[registry.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

function freshDb() {
  return openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
}

describe('session / 审计', () => {
  it('session 记账与按项目过滤', async () => {
    const db = freshDb()
    const s = beginSession(db, 'mcp-stdio', null)
    recordCall(db, { sessionId: s.id, tool: 'test_run', argsJson: '{}', resultJson: '{"ok":1}', ok: true, errorCode: null, errorMessage: null, durationMs: 5, unauthenticated: false })
    recordCall(db, { sessionId: s.id, tool: 'editor_start', argsJson: '{}', resultJson: null, ok: false, errorCode: 'E_EDITOR_DOWN', errorMessage: 'x', durationMs: 7, unauthenticated: false })
    const rows = queryCalls(db, { sessionId: s.id, limit: 10 })
    expect(rows).toHaveLength(2)
    db.close()
  })

  it('审计标注：免凭证调用（unauthenticated=true）落库可查，带凭证调用为 false', async () => {
    const db = freshDb()
    recordCall(db, { sessionId: null, tool: 'editor_status', argsJson: '{}', resultJson: null, ok: true, errorCode: null, errorMessage: null, durationMs: 3, unauthenticated: true })
    recordCall(db, { sessionId: null, tool: 'test_run', argsJson: '{}', resultJson: null, ok: true, errorCode: null, errorMessage: null, durationMs: 4, unauthenticated: false })
    const rows = queryCalls(db, { limit: 10 })
    expect(rows).toHaveLength(2)
    const byTool = new Map(rows.map((r) => [r.tool, r.unauthenticated]))
    expect(byTool.get('editor_status')).toBe(true)
    expect(byTool.get('test_run')).toBe(false)
    db.close()
  })
})

describe('ToolRegistry 审计与错误归一', () => {
  it('成功与失败都记账，未知工具与 schema 违规返回结构化错误', async () => {
    const db = freshDb()
    const reg = new ToolRegistry()
    reg.register({
      name: 'echo',
      description: 'test',
      inputSchema: z.object({ v: z.string() }),
      run: async (_ctx, args) => ({ echoed: (args as { v: string }).v })
    })
    reg.register({
      name: 'boom',
      description: 'test',
      inputSchema: z.object({}),
      run: async () => {
        throw new GatewayError(ErrorCode.EditorDown, '模拟失联')
      }
    })
    const ctx = {
      cfg: {} as GatewayConfig,
      db,
      sessionId: null,
      source: 'http' as const,
      unauthenticated: false,
      activeProject: { id: 'p1', path: 'C:/prj/p1' }
    }

    const okRec = await reg.execute(ctx, 'echo', { v: 'hi' })
    expect(okRec.ok).toBe(true)
    expect((okRec.data as { echoed: string }).echoed).toBe('hi')

    const badArgs = await reg.execute(ctx, 'echo', { v: 123 })
    expect(badArgs.ok).toBe(false)
    expect(badArgs.errorCode).toBe('E_BAD_REQUEST')

    const unknown = await reg.execute(ctx, 'nope', {})
    expect(unknown.ok).toBe(false)
    expect(unknown.errorCode).toBe('E_BAD_REQUEST')

    const boom = await reg.execute(ctx, 'boom', {})
    expect(boom.ok).toBe(false)
    expect(boom.errorCode).toBe('E_EDITOR_DOWN')

    const rows = queryCalls(db, { limit: 100 })
    expect(rows.map((r) => r.tool).sort()).toEqual(['boom', 'echo', 'echo', 'nope'])
    expect(rows.every((r) => r.ts !== '')).toBe(true)
    db.close()
  })
})
