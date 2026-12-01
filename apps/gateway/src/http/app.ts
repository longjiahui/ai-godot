/**
 * HTTP 聚合面（唯一工具入口 + 项目管理面 + 选中项目通道 + 只读审计 + godot-ai 发现端点）。
 * 鉴权 fail-closed（承前代 F2）：未配置 ANFOGAME_GATEWAY_TOKEN 时除 /health 与
 * /godot-ai/status 外全部 401 E_AUTH_REQUIRED——无凭证即拒绝，不做降级。
 * /godot-ai/status 用 godot-ai capability bearer（独立密钥，插件生命周期探活用）。
 *
 * 信封约定与壳一致：业务错误 = HTTP 200 + {c:<错误码>, data:null, message}。
 * 连接级 session：请求头 x-anfogame-session 携带已存在的 session id（缺省记账为无归属）。
 * 项目实体管理收敛于 /projects（壳专用）；全局选中项目经 /selected-project 推送（内存态）。
 */

import { Hono, type Context } from 'hono'
import type { ZodType } from 'zod'
import {
  archiveProject,
  beginSession,
  createChatThread,
  deleteChatThread,
  deleteProject,
  getActiveProject,
  getChatThread,
  getSession,
  listChatThreads,
  listProjects,
  listSessions,
  patchChatThread,
  queryCalls,
  saveChatThreadSnapshot,
  updateProject,
  getProject,
  type ChatThreadRow,
  type ProjectRow
} from '../db/repos'
import {
  createProjectFromTemplate,
  precheckRegisterDir,
  registerExistingProject
} from '../godot/project'
import { err, ok, ErrorCode, describeError, isGatewayError, type Envelope } from '../errors'
import { constantTimeEquals } from '../godotai/handshake'
import {
  chatThreadCreateBody,
  chatThreadPatchBody,
  chatThreadSnapshotBody,
  projectCreateBody,
  projectPatchBody,
  selectedProjectBody,
  type ChatThreadDetailDto,
  type ChatThreadListDto,
  type ChatThreadMetaDto,
  type ProjectCreateOutcomeDto,
  type ProjectInfoDto,
  type ProjectPrecheckDto
} from './api'
import type { Runtime } from '../runtime'
import { logger } from '../logger'

/** chat thread 行 → 元数据 DTO（剥快照）。 */
function toMetaDto(row: ChatThreadRow): ChatThreadMetaDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    projectId: row.projectId,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/** chat thread 行 → 详情 DTO（快照 JSON 解析；坏快照 fail-fast 不静默回 null）。 */
function toDetailDto(row: ChatThreadRow): ChatThreadDetailDto {
  return { ...toMetaDto(row), snapshot: parseSnapshot(row) }
}

function parseSnapshot(row: ChatThreadRow): ChatThreadDetailDto['snapshot'] {
  if (row.snapshot === null) return null
  try {
    return JSON.parse(row.snapshot) as ChatThreadDetailDto['snapshot']
  } catch (e) {
    throw new Error(`chat 会话快照损坏（id=${row.id}）: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 项目行 → 展示 DTO（ProjectRow 同构投影）。 */
function toProjectDto(row: ProjectRow): ProjectInfoDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    path: row.path,
    createdAt: row.createdAt,
    lastOpenedAt: row.lastOpenedAt,
    archivedAt: row.archivedAt
  }
}

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization')
  if (h === null) return null
  const m = /^Bearer\s+(.+)$/i.exec(h.trim())
  return m?.[1]?.trim() ?? null
}

const MAX_LIMIT = 500

function isTrue(v: string | undefined): boolean {
  return v === 'true'
}

export function buildApp(runtime: Runtime): Hono {
  const app = new Hono()
  const { cfg, db, registry, supervisor } = runtime

  // 全局错误映射（路由薄 + 错误风格唯一）：业务错误（GatewayError）= 200 + 错误信封；
  // 非业务错误 = 500 E_INTERNAL 信封（不吞栈：日志留痕）。
  app.onError((e, c) => {
    if (isGatewayError(e)) return c.json(err(e.code, describeError(e).message))
    logger.error('unhandled http error', { path: c.req.path, error: e instanceof Error ? e.stack : String(e) })
    return c.json(err(ErrorCode.Internal, e instanceof Error ? e.message : String(e)), 500)
  })

  const gatewayTokenGuard = async (c: Parameters<Parameters<Hono['use']>[1]>[0], next: () => Promise<void>): Promise<Response | void> => {
    const token = bearer(c.req.raw)
    if (cfg.httpToken === null || token === null || !constantTimeEquals(token, cfg.httpToken)) {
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

  app.use('/projects', gatewayTokenGuard)
  app.use('/projects/*', gatewayTokenGuard)
  app.use('/selected-project', gatewayTokenGuard)
  app.use('/tools', gatewayTokenGuard)
  app.use('/tools/*', gatewayTokenGuard)
  app.use('/audit', gatewayTokenGuard)
  app.use('/sessions', gatewayTokenGuard)
  app.use('/chat-threads', gatewayTokenGuard)
  app.use('/chat-threads/*', gatewayTokenGuard)

  /* ----------------------- 项目管理面（壳专用） ----------------------- */

  // 项目列表（默认过滤已归档；?includeArchived=true 管理面预留）
  app.get('/projects', (c) => {
    const projects = listProjects(db, { includeArchived: isTrue(c.req.query('includeArchived')) })
    return c.json(ok({ projects: projects.map(toProjectDto) }) satisfies Envelope<{ projects: ProjectInfoDto[] }>)
  })

  // 三模式创建（判别 body；模板链长耗时由客户端长预算承担）
  app.post('/projects', async (c) => {
    const body = await readJsonBody(c, projectCreateBody)
    if (!body.ok) return body.response
    const input = body.data
    const outcome: ProjectCreateOutcomeDto =
      input.mode === 'register'
        ? await registerExistingProject(db, cfg, {
            name: input.name,
            description: input.description ?? null,
            dir: input.dir,
            injectPlugin: input.injectPlugin
          })
        : await createProjectFromTemplate(db, cfg, {
            name: input.name,
            description: input.description ?? null,
            targetPath: input.dir,
            template: input.mode === 'template' ? input.template : 'empty'
          })
    if (outcome.kind === 'created') {
      return c.json(
        ok({
          kind: 'created',
          project: toProjectDto(outcome.project),
          importMs: outcome.importMs,
          smokeMs: outcome.smokeMs,
          filesCopied: outcome.filesCopied
        }) satisfies Envelope<ProjectCreateOutcomeDto>
      )
    }
    return c.json(ok({ kind: 'registered', project: toProjectDto(outcome.project) }) satisfies Envelope<ProjectCreateOutcomeDto>)
  })

  // 登记预检（只读探测；jail 越界以 E_PATH_ESCAPED 信封回传）
  app.get('/projects/register-precheck', (c) => {
    const dir = c.req.query('dir') ?? ''
    const result: ProjectPrecheckDto = precheckRegisterDir(cfg, dir)
    return c.json(ok(result) satisfies Envelope<ProjectPrecheckDto>)
  })

  // 项目详情（含已归档；未知 id = 200 + E_PROJECT_NOT_FOUND 信封）
  app.get('/projects/:id', (c) => {
    return c.json(ok(toProjectDto(getProject(db, c.req.param('id')))) satisfies Envelope<ProjectInfoDto>)
  })

  // 更新（name/description；path 恒不可改）
  app.patch('/projects/:id', async (c) => {
    const body = await readJsonBody(c, projectPatchBody)
    if (!body.ok) return body.response
    const row = updateProject(db, c.req.param('id'), body.data)
    return c.json(ok(toProjectDto(row)) satisfies Envelope<ProjectInfoDto>)
  })

  // 归档（软删，不级联，幂等）
  app.post('/projects/:id/archive', (c) => {
    const row = archiveProject(db, c.req.param('id'))
    return c.json(ok(toProjectDto(row)) satisfies Envelope<ProjectInfoDto>)
  })

  // 硬删除（契约层保留，无壳 UI 入口）：级联硬删 threads，sessions 悬挂保留
  app.delete('/projects/:id', (c) => {
    deleteProject(db, c.req.param('id'))
    return c.json(ok(null) satisfies Envelope<null>)
  })

  /* ----------------------- 全局选中项目（壳推送，MCP 缺省目标） ----------------------- */

  app.get('/selected-project', (c) => {
    return c.json(ok({ projectId: runtime.selectedProjectId }) satisfies Envelope<{ projectId: string | null }>)
  })

  app.put('/selected-project', async (c) => {
    const body = await readJsonBody(c, selectedProjectBody)
    if (!body.ok) return body.response
    if (body.data.projectId !== null) {
      // 必须存在且未归档（fail-fast：选中态是 MCP 缺省目标，指向无效项目即拒）
      getActiveProject(db, body.data.projectId)
    }
    runtime.selectedProjectId = body.data.projectId
    logger.info('selected project changed', { projectId: runtime.selectedProjectId })
    return c.json(ok({ projectId: runtime.selectedProjectId }) satisfies Envelope<{ projectId: string | null }>)
  })

  /* ----------------------- 工具面（唯一入口） ----------------------- */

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

  /* ----------------------- chat threads（壳内 chat 会话，恒项目绑定） ----------------------- */

  // 新建会话：项目必须存在且未归档；1:1 begin 一个 gateway session（记账归属，source=http / agent=shell-chat）
  app.post('/chat-threads', async (c) => {
    const body = await readJsonBody(c, chatThreadCreateBody)
    if (!body.ok) return body.response
    const project = getActiveProject(db, body.data.projectId)
    const row = createChatThread(db, {
      title: body.data.title ?? '新会话',
      sessionId: beginSession(db, 'http', 'shell-chat').id,
      projectId: project.id
    })
    return c.json(ok(toMetaDto(row)) satisfies Envelope<ChatThreadMetaDto>)
  })

  // 会话列表（updated_at 降序；默认过滤已归档；?projectId= 按项目 reload）
  app.get('/chat-threads', (c) => {
    const threads = listChatThreads(db, {
      projectId: c.req.query('projectId'),
      includeArchived: isTrue(c.req.query('includeArchived'))
    })
    return c.json(ok({ threads: threads.map(toMetaDto) }) satisfies Envelope<ChatThreadListDto>)
  })

  // 会话详情（含快照）
  app.get('/chat-threads/:id', (c) => {
    return c.json(ok(toDetailDto(getChatThread(db, c.req.param('id')))) satisfies Envelope<ChatThreadDetailDto>)
  })

  // 覆盖式保存快照（run 终态整体覆盖）
  app.put('/chat-threads/:id/snapshot', async (c) => {
    const id = c.req.param('id')
    const body = await readJsonBody(c, chatThreadSnapshotBody)
    if (!body.ok) return body.response
    const raw = body.data.snapshot
    const text = raw === undefined || raw === null ? null : JSON.stringify(raw)
    const row = saveChatThreadSnapshot(db, id, text)
    return c.json(ok(toMetaDto(row)) satisfies Envelope<ChatThreadMetaDto>)
  })

  // 补丁（title / archived 至少一项；archived=true 归档软删）
  app.patch('/chat-threads/:id', async (c) => {
    const body = await readJsonBody(c, chatThreadPatchBody)
    if (!body.ok) return body.response
    const row = patchChatThread(db, c.req.param('id'), { title: body.data.title, archive: body.data.archived })
    return c.json(ok(toMetaDto(row)) satisfies Envelope<ChatThreadMetaDto>)
  })

  // 删除会话（session 行保留——记账历史不随删除丢失）
  app.delete('/chat-threads/:id', (c) => {
    deleteChatThread(db, c.req.param('id'))
    return c.json(ok(null) satisfies Envelope<null>)
  })

  return app
}

/** JSON body 读取 + zod 校验统一包装：业务错误以 200 + 错误信封返回（与工具面同风格）。 */
async function readJsonBody<T>(
  c: Context,
  schema: ZodType<T>
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const text = await c.req.text()
  let raw: unknown = {}
  if (text.trim() !== '') {
    try {
      raw = JSON.parse(text) as unknown
    } catch (e) {
      return {
        ok: false,
        response: c.json(err(ErrorCode.BadRequest, `请求体不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`))
      }
    }
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const pathStr = issue !== undefined && issue.path.length > 0 ? issue.path.map(String).join('.') : ''
    return {
      ok: false,
      response: c.json(err(ErrorCode.BadRequest, `请求体校验失败${pathStr !== '' ? `（${pathStr}）` : ''}: ${JSON.stringify(issue)}`))
    }
  }
  return { ok: true, data: parsed.data }
}

function clampInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) return fallback
  return Math.min(n, MAX_LIMIT)
}
