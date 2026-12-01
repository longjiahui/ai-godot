/**
 * HTTP 聚合面（唯一工具入口 + 只读审计 + godot-ai 发现端点）。
 * 鉴权 fail-closed（承前代 F2）：未配置 ANFOGAME_GATEWAY_TOKEN 时除 /health 与
 * /godot-ai/status 外全部 401 E_AUTH_REQUIRED——无凭证即拒绝，不做降级。
 * /godot-ai/status 用 godot-ai capability bearer（独立密钥，插件生命周期探活用）。
 *
 * 信封约定与壳一致：业务错误 = HTTP 200 + {c:<错误码>, data:null, message}。
 * 连接级 session：请求头 x-anfogame-session 携带已存在的 session id（缺省记账为无归属）。
 */

import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { getSession, listSessions, queryCalls } from '../db/repos'
import { err, ok, ErrorCode, type Envelope } from '../errors'
import type { Runtime } from '../runtime'

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization')
  if (h === null) return null
  const m = /^Bearer\s+(.+)$/i.exec(h.trim())
  return m?.[1]?.trim() ?? null
}

function constantEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'ascii'), Buffer.from(b, 'ascii'))
  } catch {
    return false
  }
}

const MAX_LIMIT = 500

export function buildApp(runtime: Runtime): Hono {
  const app = new Hono()
  const { cfg, db, registry, supervisor } = runtime

  const gatewayTokenGuard = async (c: Parameters<Parameters<Hono['use']>[1]>[0], next: () => Promise<void>): Promise<Response | void> => {
    const token = bearer(c.req.raw)
    if (cfg.httpToken === null || token === null || !constantEq(token, cfg.httpToken)) {
      return c.json(err(ErrorCode.AuthRequired, 'gateway token required（fail-closed：未配置或凭证不匹配）'), 401)
    }
    await next()
  }

  // 健康检查：无需鉴权（存活 + 看护态；不含敏感信息）
  app.get('/health', (c) => c.json(ok({ alive: true, supervisor: supervisor.status() })))

  // godot-ai 生命周期探活端点（capability bearer，插件拨 WS 前的必经路径）
  app.get('/godot-ai/status', (c) => {
    const endpoint = supervisor.getEndpoint()
    const token = bearer(c.req.raw)
    if (endpoint === null || token === null || !endpoint.verifyHttpBearer(token)) {
      return c.json({ code: 'TRANSPORT_AUTH_REQUIRED', message: 'capability bearer required' }, 401)
    }
    return c.json(endpoint.statusPayload())
  })

  app.use('/tools', gatewayTokenGuard)
  app.use('/tools/*', gatewayTokenGuard)
  app.use('/audit', gatewayTokenGuard)
  app.use('/sessions', gatewayTokenGuard)

  // 工具目录
  app.get('/tools', (c) => c.json(ok(registry.list())))

  // 工具调用（唯一入口）
  app.post('/tools/:name', async (c) => {
    const name = c.req.param('name')
    if (!registry.has(name)) {
      return c.json(err(ErrorCode.BadRequest, `未知工具: ${name}`))
    }
    let rawArgs: unknown = {}
    const bodyText = await c.req.text()
    if (bodyText.trim() !== '') {
      try {
        rawArgs = JSON.parse(bodyText)
      } catch (e) {
        return c.json(err(ErrorCode.BadRequest, `请求体不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`))
      }
    }

    const sessionHeader = c.req.header('x-anfogame-session')
    let sessionId: string | null = null
    if (sessionHeader !== undefined && sessionHeader.trim() !== '') {
      const row = getSession(db, sessionHeader.trim())
      if (row === undefined) {
        return c.json(err(ErrorCode.BadRequest, `session 不存在: ${sessionHeader.trim()}`))
      }
      sessionId = row.id
    }

    const rec = await registry.execute(runtime.toolContext(sessionId, 'http'), name, rawArgs)
    if (rec.ok) return c.json(ok(rec.data) satisfies Envelope<unknown>)
    return c.json(err(rec.errorCode ?? ErrorCode.Internal, rec.errorMessage ?? 'unknown'))
  })

  // 只读审计（不拦截不审批，只查询）
  app.get('/audit', (c) => {
    const q = c.req.query()
    const limit = clampInt(q['limit'], 50)
    const offset = clampInt(q['offset'], 0)
    const okParam = q['ok']
    const rows = queryCalls(db, {
      tool: q['tool'],
      sessionId: q['session'],
      projectId: q['project'],
      ok: okParam === 'true' ? true : okParam === 'false' ? false : undefined,
      limit,
      offset
    })
    return c.json(ok({ rows, limit, offset }))
  })

  // session 列表（只读）
  app.get('/sessions', (c) => {
    const limit = clampInt(c.req.query('limit'), 50)
    return c.json(ok({ rows: listSessions(db, limit) }))
  })

  return app
}

function clampInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) return fallback
  return Math.min(n, MAX_LIMIT)
}
