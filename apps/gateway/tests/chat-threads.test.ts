/**
 * chat thread HTTP 面集成测试：鉴权 fail-closed + 全生命周期 CRUD（恒绑定 boot 项目）+
 * 归档软删过滤 + 1:1 session 记账 + 快照覆盖保存。runtime 以最小 stub 构造（只覆盖 buildApp 用到的面）。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db/client'
import { listSessions } from '../src/db/repos'
import { buildApp } from '../src/http/app'
import { ErrorCode, type Envelope } from '../src/errors'
import type { GatewayConfig } from '../src/config'
import type { Runtime } from '../src/runtime'
import type { ToolRegistry } from '../src/tools/registry'
import type { EditorSupervisor } from '../src/editor/supervisor'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-gw-thread-test-'))
const ACTIVE_PROJECT = { id: 'boot-project-1', path: 'C:/prj/boot' }
afterAll(() => {
  // Windows：WAL 句柄释放有延迟，重试清理；彻底失败留痕（OS 临时目录兜底但不静默）
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[chat-threads.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

function buildTestApp(httpToken: string | null): { app: ReturnType<typeof buildApp>; db: ReturnType<typeof openDb> } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  const runtime = {
    cfg: { httpToken } as GatewayConfig,
    db,
    registry: { list: () => [], has: () => false } as unknown as ToolRegistry,
    activeProject: ACTIVE_PROJECT,
    supervisor: {
      status: () => ({ running: false }),
      getEndpoint: () => null
    } as unknown as EditorSupervisor
  } as Runtime
  return { app: buildApp(runtime), db }
}

function authed(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers)
  headers.set('authorization', 'Bearer tok')
  return { ...init, headers }
}

async function readEnvelope(res: Response): Promise<Envelope<unknown>> {
  expect(res.status).toBe(200)
  return (await res.json()) as Envelope<unknown>
}

describe('chat thread HTTP 面', () => {
  it('未带凭证 fail-closed 401', async () => {
    const { app, db } = buildTestApp('tok')
    const res = await app.request('/chat-threads')
    expect(res.status).toBe(401)
    db.close()
  })

  it('全生命周期：create（boot 项目 stamp）→ list → detail → snapshot → patch → delete → 查无', async () => {
    const { app, db } = buildTestApp('tok')

    // create（缺省标题）+ 1:1 session 记账；projectId 由 gateway stamp = boot 绑定项目（body 不可指定）
    const created = (await readEnvelope(await app.request('/chat-threads', authed({ method: 'POST', body: '{}' })))) as Extract<
      Envelope<{ id: string; projectId: string; title: string; sessionId: string }>,
      { c: 0 }
    >
    expect(created.data.title).toBe('新会话')
    expect(created.data.projectId).toBe(ACTIVE_PROJECT.id)
    expect(created.data.sessionId).not.toBe('')
    const sessions = listSessions(db, 10)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.agent).toBe('shell-chat')
    expect(sessions[0]!.source).toBe('http')

    // create（显式标题）
    const named = (await readEnvelope(
      await app.request('/chat-threads', authed({ method: 'POST', body: JSON.stringify({ title: '建游戏' }) }))
    )) as Extract<Envelope<{ id: string; title: string }>, { c: 0 }>
    expect(named.data.title).toBe('建游戏')

    // list（updated_at 降序：named 在前）+ body 混入 projectId 被 strict 拒绝（boot stamp 单源）
    const list = (await readEnvelope(await app.request('/chat-threads', authed({ method: 'GET' })))) as Extract<
      Envelope<{ threads: Array<{ id: string; projectId: string; snapshot?: unknown }> }>,
      { c: 0 }
    >
    expect(list.data.threads).toHaveLength(2)
    expect(list.data.threads[0]!.id).toBe(named.data.id)
    expect(list.data.threads.every((t) => t.projectId === ACTIVE_PROJECT.id)).toBe(true)
    expect('snapshot' in list.data.threads[0]!).toBe(false) // 列表面不含快照
    const badBody = await readEnvelope(
      await app.request('/chat-threads', authed({ method: 'POST', body: JSON.stringify({ projectId: 'x' }) }))
    )
    expect(badBody.c).toBe(ErrorCode.BadRequest)

    // detail：无快照为 null；未知 id → 业务错误信封（200 + E_CHAT_THREAD_NOT_FOUND）
    const detail = (await readEnvelope(await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'GET' })))) as Extract<
      Envelope<{ snapshot: unknown }>,
      { c: 0 }
    >
    expect(detail.data.snapshot).toBeNull()
    const missing = await readEnvelope(await app.request('/chat-threads/no-such-id', authed({ method: 'GET' })))
    expect(missing.c).toBe(ErrorCode.ChatThreadNotFound)

    // snapshot 覆盖保存（对象 → 取回解析相等；null 清空）
    const snapshotPayload = { messages: [{ role: 'user', content: 'hi' }], version: 1 }
    const saved = (await readEnvelope(
      await app.request(`/chat-threads/${created.data.id}/snapshot`, authed({ method: 'PUT', body: JSON.stringify({ snapshot: snapshotPayload }) }))
    )) as Extract<Envelope<{ id: string }>, { c: 0 }>
    expect(saved.data.id).toBe(created.data.id)
    const detail2 = (await readEnvelope(await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'GET' })))) as Extract<
      Envelope<{ snapshot: unknown }>,
      { c: 0 }
    >
    expect(detail2.data.snapshot).toEqual(snapshotPayload)

    // patch title / archived + 未知字段拒绝（.strict()）+ 空 patch 拒绝
    const renamed = (await readEnvelope(
      await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'PATCH', body: JSON.stringify({ title: '重构场景' }) }))
    )) as Extract<Envelope<{ title: string }>, { c: 0 }>
    expect(renamed.data.title).toBe('重构场景')
    const badPatch = await readEnvelope(
      await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'PATCH', body: JSON.stringify({ title: 'x', extra: 1 }) }))
    )
    expect(badPatch.c).toBe(ErrorCode.BadRequest)
    const emptyPatch = await readEnvelope(await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'PATCH', body: '{}' })))
    expect(emptyPatch.c).toBe(ErrorCode.BadRequest)

    // 归档：archived=true → 列表默认过滤；includeArchived=true 可见
    const archived = (await readEnvelope(
      await app.request(`/chat-threads/${created.data.id}`, authed({ method: 'PATCH', body: JSON.stringify({ archived: true }) }))
    )) as Extract<Envelope<{ id: string }>, { c: 0 }>
    expect(archived.data.id).toBe(created.data.id)
    const afterArchive = (await readEnvelope(await app.request('/chat-threads', authed({ method: 'GET' })))) as Extract<
      Envelope<{ threads: unknown[] }>,
      { c: 0 }
    >
    expect(afterArchive.data.threads.some((t) => (t as { id: string }).id === created.data.id)).toBe(false)
    const withArchived = (await readEnvelope(
      await app.request('/chat-threads?includeArchived=true', authed({ method: 'GET' }))
    )) as Extract<Envelope<{ threads: Array<{ id: string }> }>, { c: 0 }>
    expect(withArchived.data.threads.some((t) => t.id === created.data.id)).toBe(true)

    // delete → 再查业务错误
    const del = await readEnvelope(await app.request(`/chat-threads/${named.data.id}`, authed({ method: 'DELETE' })))
    expect(del.c).toBe(0)
    const afterDel = await readEnvelope(await app.request(`/chat-threads/${named.data.id}`, authed({ method: 'GET' })))
    expect(afterDel.c).toBe(ErrorCode.ChatThreadNotFound)
    // 删除 thread 不删 session 行（记账历史保留：created + named 各 1，共 2）
    expect(listSessions(db, 10)).toHaveLength(2)

    db.close()
  })
})
