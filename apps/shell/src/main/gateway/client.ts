/**
 * GatewayClient：壳 main 对 gateway HTTP 面的统一出站出口。
 *
 * 契约 SSOT = apps/gateway/openapi.yml → src/http/generated/schema.d.ts（@anfogame/gateway/http-schema）：
 * 路径 / 方法 / 查询与头参数 / DTO 全部来自生成类型（openapi-fetch 路径字面量方法），
 * 路径拼错、方法写错在编译期报错；本文件只承载业务语义
 * （信封解包、结构化工具结果、传输兜底、结果的运行时形状收窄）。
 * 契约↔实现的端到端兼容由 gateway/tests/gateway-client-compat.test.ts 锁定。
 */

import createClient from 'openapi-fetch'
import type { components, operations, paths } from '@anfogame/gateway/http-schema'
import { type ToolName } from '@anfogame/gateway/schema'
import { ServiceError } from '../errors'
import { logger } from '../logger'

/** 生成的契约类型（SSOT）。 */
type components_ = components['schemas']

/** 工具调用结构化结果（gateway registry ToolCallRecord 的 HTTP 投影）。 */
export interface ToolOutcome {
  ok: boolean
  data?: unknown
  errorCode?: string
  errorMessage?: string
}

export interface GatewayClientOptions {
  baseUrl: string
  token: string
  /** fetch 注入（协议兼容测试：内存级直连 Hono app.request；生产恒为全局 fetch） */
  fetchImpl?: typeof fetch
}

/** 默认单请求超时：thread CRUD 等小请求；长耗时工具调用在方法上显式放大。 */
const DEFAULT_TIMEOUT_MS = 15_000
/** 工具面（test_run 120s 等）的客户端预算。 */
const LONG_TIMEOUT_MS = 300_000

// ---- 编译期契约锁（AssertEqual：生成类型 ↔ 本仓其他 SSOT，漂移即 typecheck 红）----
type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

/** 工具名：openapi.yml 枚举 ↔ gateway schema SSOT 的 TOOL_NAMES（工具注册表唯一事实）。 */
type SpecToolName = NonNullable<operations['callTool']['parameters']>['path'] extends infer P
  ? P extends { name: infer N }
    ? N
    : never
  : never
const _lockToolNames: AssertEqual<ToolName, SpecToolName> = true
/** 信封错误臂键集：恒为 c/data(null)/message 三键。 */
const _lockEnvelopeError: AssertEqual<
  components_['EnvelopeError'],
  { c: components_['EnvelopeError']['c']; data: null; message: string }
> = true
void _lockToolNames
void _lockEnvelopeError

export class GatewayClient {
  private readonly client: ReturnType<typeof createClient<paths>>
  private readonly fetchImpl: typeof fetch

  constructor(opts: GatewayClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch
    const baseUrl = opts.baseUrl.replace(/\/+$/, '')
    this.client = createClient<paths>({
      baseUrl,
      fetch: (req) => this.timedFetch(req),
      // 鉴权：全请求携带（fail-closed 由 gateway 侧把关；401 经非 200 分支 fail-fast）
      headers: { authorization: `Bearer ${opts.token}` }
    })
  }

  /* ----------------------------- 工具面（唯一入口） ----------------------------- */

  /**
   * 调用聚合工具面。结构化返回（业务错误不抛，模型可自纠）；传输级失败同样结构化
   * （E_GATEWAY_UNREACHABLE）并留痕——run 不因单次工具失败中断，由模型决定重试或换路。
   */
  async callTool(name: ToolName, args: unknown, sessionId: string | null): Promise<ToolOutcome> {
    try {
      const { data, response } = await this.client.POST('/tools/{name}', {
        params: {
          path: { name },
          header: sessionId !== null ? { 'x-anfogame-session': sessionId } : undefined
        },
        body: (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>
      })
      const payload = this.unwrapEnvelope<unknown>(data, response.status)
      return { ok: true, data: payload }
    } catch (e) {
      // 信封业务错误（assertOk 抛 ServiceError）与传输失败都结构化回传模型
      if (e instanceof ServiceError) {
        return { ok: false, errorCode: e.code, errorMessage: e.message }
      }
      const message = e instanceof Error ? e.message : String(e)
      logger.error('gateway tool transport failed', { tool: name, error: message })
      return { ok: false, errorCode: 'E_GATEWAY_UNREACHABLE', errorMessage: `gateway 工具调用传输失败（${name}）: ${message}` }
    }
  }

  /** 工具调用的严格形态（壳 UI 用）：业务错误上抛交 IPC 信封。 */
  async callToolStrict(name: ToolName, args: unknown): Promise<unknown> {
    const outcome = await this.callTool(name, args, null)
    if (!outcome.ok) throw new ServiceError(outcome.errorCode ?? 'E_GATEWAY_UNREACHABLE', outcome.errorMessage ?? 'gateway 工具调用失败')
    return outcome.data
  }

  /* ----------------------------- chat threads（专用 HTTP 面，恒绑定 boot 项目） ----------------------------- */

  async createThread(title?: string): Promise<components_['ChatThreadMeta']> {
    const body: components_['ChatThreadCreateBody'] = title === undefined ? {} : { title }
    const { data, response } = await this.client.POST('/chat-threads', { body })
    return this.unwrapEnvelope<components_['ChatThreadMeta']>(data, response.status)
  }

  async listThreads(): Promise<components_['ChatThreadMeta'][]> {
    const { data, response } = await this.client.GET('/chat-threads')
    return this.unwrapEnvelope<{ threads: components_['ChatThreadMeta'][] }>(data, response.status).threads
  }

  async getThread(id: string): Promise<components_['ChatThreadDetail']> {
    const { data, response } = await this.client.GET('/chat-threads/{id}', { params: { path: { id } } })
    return this.unwrapEnvelope<components_['ChatThreadDetail']>(data, response.status)
  }

  async saveThreadSnapshot(id: string, snapshot: unknown): Promise<components_['ChatThreadMeta']> {
    const { data, response } = await this.client.PUT('/chat-threads/{id}/snapshot', {
      params: { path: { id } },
      // snapshot: null | unknown——契约 schema oneOf null / true（任意 JSON）
      body: { snapshot }
    })
    // 显式泛型：data 臂为 unknown，靠上下文推断会收窄失配
    return this.unwrapEnvelope<components_['ChatThreadMeta']>(data, response.status)
  }

  async renameThread(id: string, title: string): Promise<components_['ChatThreadMeta']> {
    const { data, response } = await this.client.PATCH('/chat-threads/{id}', {
      params: { path: { id } },
      body: { title }
    })
    return this.unwrapEnvelope<components_['ChatThreadMeta']>(data, response.status)
  }

  /** 归档会话（软删标记；gateway PATCH archived:true）。 */
  async archiveThread(id: string): Promise<components_['ChatThreadMeta']> {
    const { data, response } = await this.client.PATCH('/chat-threads/{id}', {
      params: { path: { id } },
      body: { archived: true }
    })
    return this.unwrapEnvelope<components_['ChatThreadMeta']>(data, response.status)
  }

  async deleteThread(id: string): Promise<void> {
    const { data, response } = await this.client.DELETE('/chat-threads/{id}', { params: { path: { id } } })
    this.unwrapEnvelope<unknown>(data, response.status)
  }

  /* ----------------------------- 内部：信封解包 + 传输兜底 ----------------------------- */

  /**
   * 信封解包（信任边界）：入参为生成的 200 信封 union——注意 openapi-fetch 的 Readable
   * 助手会把 `data: null` 字面量字段从客户端类型剥掉（NonNullable<null> extends $Write 恒真），
   * 所以这里收 unknown 做运行时收窄，不与库的类型体操纠缠；形状保证 = 路径类型 +
   * AssertEqual 锁 + gateway-client-compat 兼容测试。业务错误抛 ServiceError(code)；
   * 非 200 fail-fast 不静默。
   */
  private unwrapEnvelope<T>(body: unknown, status: number): T {
    if (body === undefined) {
      throw new ServiceError('E_GATEWAY_BAD_RESPONSE', `gateway HTTP ${String(status)}（无 200 响应体）`)
    }
    if (typeof body !== 'object' || body === null || !('c' in body)) {
      throw new ServiceError('E_GATEWAY_BAD_RESPONSE', 'gateway 信封形状违约（缺 c）')
    }
    const rec = body as Record<string, unknown>
    if (rec['c'] === 0) return rec['data'] as T
    if (typeof rec['c'] === 'string' && rec['data'] === null && typeof rec['message'] === 'string') {
      throw new ServiceError(rec['c'], rec['message'])
    }
    throw new ServiceError('E_GATEWAY_BAD_RESPONSE', 'gateway 信封形状违约')
  }

  /** 传输兜底：超时按路径选择（工具面长预算）+ 禁跟随重定向；主进程消息泵永不因 gateway 请求阻塞。 */
  private async timedFetch(req: Request): Promise<Response> {
    const timeoutMs = req.url.includes('/tools/') ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS
    return this.fetchImpl(req, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  }
}
