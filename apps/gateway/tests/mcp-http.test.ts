/**
 * /mcp streamable-HTTP 端点协议测试（内存级端到端）：
 * 真实 buildApp + MCP SDK 真 Client（StreamableHTTPClientTransport，fetch 注入直连 app.request）——
 * 锁定：token fail-closed（401 信封）、initialize/tools list/tools call 全链、stateless 零 session 残留、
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
  args: unknown
}

const calls: RecordedCall[] = []
let nextExecute: 'ok' | 'fail' = 'ok'

function buildStack(): { app: ReturnType<typeof buildApp>; db: ReturnType<typeof openDb> } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  // 工具注册表 stub：记录调用上下文（source/sessionId 归属），数据回显验证信封透传
  const registry = {
    list: () => [
      { name: 'editor_status', description: 'stub', inputSchema: { type: 'object' } },
      { name: 'test_run', description: 'stub', inputSchema: { type: 'object' } }
    ],
    has: () => true,
    execute: async (ctx: ToolContext, name: string, args: unknown) => {
      calls.push({ name, source: ctx.source, sessionId: ctx.sessionId, args })
      return nextExecute === 'ok'
        ? { ok: true, data: { echoed: name } }
        : { ok: false, errorCode: 'E_TEST_FAILED', errorMessage: 'stub 失败' }
    }
  } as unknown as ToolRegistry
  const runtime = {
    cfg: { httpToken: TOKEN } as GatewayConfig,
    db,
    registry,
    activeProject: { id: 'boot-project', path: 'C:/prj/boot' },
    supervisor: { status: () => ({ running: false }), getEndpoint: () => null } as unknown as EditorSupervisor,
    toolContext: (sessionId: string | null, source: ToolContext['source']) => ({
      cfg: runtime.cfg,
      db,
      sessionId,
      source,
      activeProject: runtime.activeProject
    })
  } as unknown as Runtime
  return { app: buildApp(runtime), db }
}

/** 真 Client 的 fetch 注入：转发 app.request 并附加 Bearer（鉴权头与生产 client 同形）。 */
function fetchImplFor(app: ReturnType<typeof buildApp>, token: string): FetchLike {
  return async (url, init) => {
    const u = new URL(typeof url === 'string' ? url : url.toString())
    const headers = new Headers(init?.headers)
    headers.set('authorization', `Bearer ${token}`)
    return app.request(u.pathname + u.search, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body ?? undefined
    })
  }
}

describe('/mcp streamable-HTTP 面', () => {
  it('token fail-closed：无/错 token 一律 401 信封（/health 与 /godot-ai/status 同风格）', async () => {
    const { app } = buildStack()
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

  it('GET/DELETE 恒 405（stateless 不提供 SSE 流与 session 删除），鉴权在前', async () => {
    const { app } = buildStack()
    const get = await app.request('/mcp', { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } })
    expect(get.status).toBe(405)
    const del = await app.request('/mcp', { method: 'DELETE', headers: { authorization: `Bearer ${TOKEN}` } })
    expect(del.status).toBe(405)
    const getNoAuth = await app.request('/mcp', { method: 'GET' })
    expect(getNoAuth.status).toBe(401)
  })

  it('真 Client 全链：initialize → tools/list → tools/call（信封 + isError）→ stateless 零 session 残留', async () => {
    const { app, db } = buildStack()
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
    expect(calls.length).toBe(2)
    expect(calls.every((c) => c.source === 'mcp-http')).toBe(true)
    expect(calls.every((c) => c.sessionId === null)).toBe(true)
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
