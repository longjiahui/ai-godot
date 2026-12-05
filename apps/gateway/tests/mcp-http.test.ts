/**
 * /mcp streamable-HTTP 端点协议测试（内存级端到端）：
 * 真实 buildApp + MCP SDK 真 Client（StreamableHTTPClientTransport，fetch 注入直连 app.request）——
 * 锁定：鉴权两态（required fail-closed：401 信封 / optional 免凭证放行但带头仍校验）、initialize/tools list/
 * tools call 全链、stateless 零 session 残留、免凭证调用的审计标注（unauthenticated）、
 * 工具结果信封与 HTTP 工具面同约定（{c:0,data} | {c,message} + isError）、GET/DELETE 405。
 * 任何传输层改动导致 MCP 协议漂移，此测试必红。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { openDb } from '../src/db/client'
import { listSessions } from '../src/db/repos'
import { buildApp } from '../src/http/app'
import type { GatewayConfig } from '../src/config'
import type { Runtime } from '../src/runtime'
import type { ToolRegistry, ToolContext } from '../src/tools/registry'
import type { EditorSupervisor } from '../src/editor/supervisor'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-mcp-http-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[mcp-http.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

const TOKEN = 'mcp-http-test-token'

interface RecordedCall {
  name: string
  source: ToolContext['source']
  sessionId: string | null
  unauthenticated: boolean
  args: unknown
}

const calls: RecordedCall[] = []
let nextExecute: 'ok' | 'fail' = 'ok'

function buildStack(opts: { mcpAuth?: 'required' | 'optional' } = {}): { app: ReturnType<typeof buildApp>; db: ReturnType<typeof openDb> } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  // 工具注册表 stub：记录调用上下文（source/sessionId/凭证态归属），数据回显验证信封透传
  const registry = {
    list: () => [
      { name: 'editor_status', description: 'stub', inputSchema: { type: 'object' } },
      { name: 'test_run', description: 'stub', inputSchema: { type: 'object' } }
    ],
    has: () => true,
    execute: async (ctx: ToolContext, name: string, args: unknown) => {
      calls.push({ name, source: ctx.source, sessionId: ctx.sessionId, unauthenticated: ctx.unauthenticated, args })
      return nextExecute === 'ok'
        ? { ok: true, data: { echoed: name } }
        : { ok: false, errorCode: 'E_TEST_FAILED', errorMessage: 'stub 失败' }
    }
  } as unknown as ToolRegistry
  const runtime = {
    cfg: { httpToken: TOKEN, mcpAuth: opts.mcpAuth ?? 'required' } as GatewayConfig,
    db,
    registry,
    activeProject: { id: 'boot-project', path: 'C:/prj/boot' },
    supervisor: { status: () => ({ running: false }), getEndpoint: () => null } as unknown as EditorSupervisor,
    toolContext: (sessionId: string | null, source: ToolContext['source'], unauthenticated = false) => ({
      cfg: runtime.cfg,
      db,
      sessionId,
      source,
      unauthenticated,
      activeProject: runtime.activeProject
    })
  } as unknown as Runtime
  return { app: buildApp(runtime), db }
}

/** 真 Client 的 fetch 注入：转发 app.request 并按需附加 Bearer（token=null = 不带头，走免鉴权通道）。 */
function fetchImplFor(app: ReturnType<typeof buildApp>, token: string | null): FetchLike {
  return async (url, init) => {
    const u = new URL(typeof url === 'string' ? url : url.toString())
    const headers = new Headers(init?.headers)
    if (token !== null) headers.set('authorization', `Bearer ${token}`)
    return app.request(u.pathname + u.search, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body ?? undefined
    })
  }
}

describe('/mcp streamable-HTTP 面', () => {
  it('required 模式：token fail-closed：无/错 token 一律 401 信封（/health 与 /godot-ai/status 同风格）', async () => {
    const { app } = buildStack({ mcpAuth: 'required' })
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const noAuth = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    expect(noAuth.status).toBe(401)
    expect(((await noAuth.json()) as { c: string }).c).toBe('E_AUTH_REQUIRED')

    const badAuth = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer wrong` },
      body
    })
    expect(badAuth.status).toBe(401)
  })

  it('optional 模式：未带凭证放行（真 Client 全链），带错 token 仍 401（带头即校验）', async () => {
    const { app } = buildStack({ mcpAuth: 'optional' })
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })

    // 未带凭证 → 放行（不返回 401）
    const noAuth = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body
    })
    expect(noAuth.status).toBe(200)

    // 带错 token → 仍 401（不静默降级成放行）
    const badAuth = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer wrong` },
      body
    })
    expect(badAuth.status).toBe(401)

    // 畸形头（带了但无法解析）→ 同样 401
    const malformed = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Token abc' },
      body
    })
    expect(malformed.status).toBe(401)
  })

  it('optional 模式：免凭证调用的审计标注 unauthenticated=true（带头调用的为 false）', async () => {
    const { app } = buildStack({ mcpAuth: 'optional' })
    const base = calls.length
    const client = new Client({ name: 'compat-client', version: '0.0.0' })
    // 无 Authorization 头：走免鉴权通道
    const transport = new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch: fetchImplFor(app, null) })
    await client.connect(transport)
    await client.callTool({ name: 'editor_status', arguments: {} })
    await client.close()

    const free = calls.slice(base).filter((c) => c.name === 'editor_status')
    expect(free).toHaveLength(1)
    expect(free[0]!.unauthenticated).toBe(true)

    // 带正确 token 的调用 → unauthenticated=false
    const { app: app2 } = buildStack({ mcpAuth: 'optional' })
    const base2 = calls.length
    const client2 = new Client({ name: 'compat-client', version: '0.0.0' })
    const transport2 = new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch: fetchImplFor(app2, TOKEN) })
    await client2.connect(transport2)
    await client2.callTool({ name: 'test_run', arguments: {} })
    await client2.close()
    const withToken = calls.slice(base2).filter((c) => c.name === 'test_run')
    expect(withToken).toHaveLength(1)
    expect(withToken[0]!.unauthenticated).toBe(false)
  })

  it('GET/DELETE 恒 405（stateless 不提供 SSE 流与 session 删除），鉴权在前', async () => {
    const { app } = buildStack({ mcpAuth: 'required' })
    const get = await app.request('/mcp', { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } })
    expect(get.status).toBe(405)
    const del = await app.request('/mcp', { method: 'DELETE', headers: { authorization: `Bearer ${TOKEN}` } })
    expect(del.status).toBe(405)
    const getNoAuth = await app.request('/mcp', { method: 'GET' })
    expect(getNoAuth.status).toBe(401)
  })

  it('真 Client 全链：initialize → tools/list → tools/call（信封 + isError）→ stateless 零 session 残留', async () => {
    const { app, db } = buildStack()
    const base = calls.length
    const client = new Client({ name: 'compat-client', version: '0.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch: fetchImplFor(app, TOKEN) })
    await client.connect(transport)

    const tools = await client.listTools()
    expect(tools.tools.map((t) => t.name)).toContain('editor_status')

    // 成功调用：信封在 content[0].text（{c:0,data}），isError 缺省
    const ok = (await client.callTool({ name: 'editor_status', arguments: {} })) as {
      isError?: boolean
      content: Array<{ type: string; text: string }>
    }
    expect(ok.isError).toBeFalsy()
    const okPayload = JSON.parse(ok.content[0]!.text) as { c: number; data: { echoed: string } }
    expect(okPayload).toEqual({ c: 0, data: { echoed: 'editor_status' } })

    // 失败调用：isError=true，信封错误臂（{c:<code>,message}）——模型可自纠的结构化语义
    nextExecute = 'fail'
    const bad = (await client.callTool({ name: 'test_run', arguments: {} })) as {
      isError?: boolean
      content: Array<{ type: string; text: string }>
    }
    expect(bad.isError).toBe(true)
    const badPayload = JSON.parse(bad.content[0]!.text) as { c: string; message: string }
    expect(badPayload.c).toBe('E_TEST_FAILED')
    expect(badPayload.message).toContain('stub 失败')
    nextExecute = 'ok'

    // 归属：source=mcp-http、sessionId 恒 null（stateless 不制造 session 行）
    const mine = calls.slice(base)
    expect(mine.length).toBe(2)
    expect(mine.every((c) => c.source === 'mcp-http')).toBe(true)
    expect(mine.every((c) => c.sessionId === null)).toBe(true)
    expect(mine.every((c) => c.unauthenticated === false)).toBe(true)
    expect(listSessions(db, 100)).toHaveLength(0)

    await client.close()
    db.close()
  })

  it('错误 token 的真 Client：connect 即被拒（非 JSON-RPC 401 响应）', async () => {
    const { app } = buildStack()
    const client = new Client({ name: 'compat-client', version: '0.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch: fetchImplFor(app, 'wrong') })
    await expect(client.connect(transport)).rejects.toThrow()
  })
})
