/**
 * gateway ↔ 壳 协议兼容测试（内存级端到端）：
 * 真实 buildApp（真路由/真 repos/真临时 SQLite）+ 壳侧 GatewayClient（fetch 注入直连
 * Hono app.request）——锁定路径/方法/头（x-anfogame-session）/信封解包/DTO 形状/
 * 结构化错误语义的全链一致性。任何一侧单独改动导致协议漂移，此测试必红。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db/client'
import { beginSession } from '../src/db/repos'
import { buildApp } from '../src/http/app'
import { GatewayClient } from '../../shell/src/main/gateway/client'
import type { GatewayConfig } from '../src/config'
import type { Runtime } from '../src/runtime'
import type { ToolRegistry } from '../src/tools/registry'
import type { EditorSupervisor } from '../src/editor/supervisor'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-compat-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[compat.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

const TOKEN = 'compat-token'
const calls: Array<{ name: string; sessionId: string | null; args: unknown }> = []

function buildStack(): { client: GatewayClient; db: ReturnType<typeof openDb>; app: ReturnType<typeof buildApp> } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  // 工具注册表 stub：记录调用上下文（含 session 归属），回显数据验证信封 data 透传
  const registry = {
    list: () => [],
    has: () => true,
    execute: async (ctx: { sessionId: string | null }, name: string, args: unknown) => {
      calls.push({ name, sessionId: ctx.sessionId, args })
      return { ok: true, data: { echoed: name, sessionId: ctx.sessionId } }
    }
  } as unknown as ToolRegistry
  const runtime = {
    cfg: { httpToken: TOKEN, repoRoot: path.join(dir, 'protected-repo') } as GatewayConfig,
    db,
    registry,
    selectedProjectId: null as string | null,
    supervisor: { status: () => ({ running: false }), getEndpoint: () => null } as unknown as EditorSupervisor,
    toolContext: (sessionId: string | null, source: 'http') => ({
      cfg: runtime.cfg,
      db,
      sessionId,
      source,
      selectedProjectId: runtime.selectedProjectId
    })
  } as unknown as Runtime
  const app = buildApp(runtime)
  const fetchImpl: typeof fetch = ((input: Request) => {
    const url = new URL(input.url)
    // fetch(Request, init) 第二参可覆盖 redirect/signal——app.request 不支持 init.redirect，仅透传必需字段
    return app.request(url.pathname + url.search, {
      method: input.method,
      headers: input.headers,
      body: input.body
    })
  }) as typeof fetch
  const client = new GatewayClient({ baseUrl: 'http://test', token: TOKEN, fetchImpl })
  return { client, db, app }
}

/** 伪造一个最小已登记项目目录（含 project.godot）供 register 模式与选中态用例。 */
function makeFixtureProject(name: string): string {
  const dirPath = path.join(dir, name)
  mkdirSync(dirPath, { recursive: true })
  writeFileSync(path.join(dirPath, 'project.godot'), 'config_version=5\n', 'utf-8')
  return dirPath
}

describe('GatewayClient ↔ gateway HTTP 面协议兼容', () => {
  it('chat thread 全生命周期（恒项目绑定）：create/list/get/snapshot/rename/archive/delete', async () => {
    const { client, db } = buildStack()
    const fixture = makeFixtureProject('thread-fixture')
    const createdOutcome = await client.createProject({ mode: 'register', dir: fixture, injectPlugin: false })
    if (createdOutcome.kind !== 'registered') throw new Error('register 应返回 registered')
    const projectId = createdOutcome.project.id

    const meta = await client.createThread(projectId)
    expect(Object.keys(meta).sort()).toEqual(['createdAt', 'id', 'projectId', 'sessionId', 'title', 'updatedAt'])
    expect(meta.title).toBe('新会话')
    expect(meta.projectId).toBe(projectId)
    expect(meta.sessionId).not.toBe('')

    // 快照覆盖保存 → 详情读回（unknown JSON 往返一致）
    const snapshot = { messages: [{ role: 'user', text: 'hi' }], version: 7 }
    const saved = await client.saveThreadSnapshot(meta.id, snapshot)
    expect(saved.id).toBe(meta.id)
    const detail = await client.getThread(meta.id)
    expect(detail.snapshot).toEqual(snapshot)
    expect(detail.title).toBe('新会话')

    // rename + list（按项目过滤）+ archive（默认列表过滤）+ delete
    const renamed = await client.renameThread(meta.id, '兼容测试')
    expect(renamed.title).toBe('兼容测试')
    const threads = await client.listThreads({ projectId })
    expect(threads.some((t) => t.id === meta.id)).toBe(true)
    const archivedMeta = await client.archiveThread(meta.id)
    expect(archivedMeta.id).toBe(meta.id)
    expect(await client.listThreads({ projectId })).toHaveLength(0)
    await client.deleteThread(meta.id)
    await expect(client.getThread(meta.id)).rejects.toMatchObject({ code: 'E_CHAT_THREAD_NOT_FOUND' })
    // session 行保留（记账历史不丢）
    expect(beginSession(db, 'http', 'probe')).toBeDefined()
    db.close()
  })

  it('项目 HTTP 面：register/update/archive/precheck/列表/详情（DTO 形状 + 判别 union）', async () => {
    const { client, db } = buildStack()
    const fixture = makeFixtureProject('proj-fixture')

    // register（零侵入）：判别 union 的 registered 臂
    const registered = await client.createProject({ mode: 'register', dir: fixture, injectPlugin: false })
    expect(registered.kind).toBe('registered')
    if (registered.kind !== 'registered') throw new Error('unreachable')
    const project = registered.project
    expect(Object.keys(project).sort()).toEqual([
      'archivedAt',
      'createdAt',
      'description',
      'id',
      'lastOpenedAt',
      'name',
      'path'
    ])
    expect(project.description).toBeNull()
    expect(project.archivedAt).toBeNull()
    expect(project.name).toBe('proj-fixture') // name 缺省 = 目录名

    // 重复登记同路径 → E_PROJECT_EXISTS；缺 project.godot → E_PROJECT_INVALID
    await expect(client.createProject({ mode: 'register', dir: fixture, injectPlugin: false })).rejects.toMatchObject({
      code: 'E_PROJECT_EXISTS'
    })
    const emptyDir = path.join(dir, 'empty-dir')
    mkdirSync(emptyDir, { recursive: true })
    await expect(client.createProject({ mode: 'register', dir: emptyDir, injectPlugin: false })).rejects.toMatchObject({
      code: 'E_PROJECT_INVALID'
    })

    // update（PATCH 语义）：description 写入 → 清空（null）；name 改名
    const renamed = await client.updateProject(project.id, { name: '改名项目', description: '描述文本' })
    expect(renamed.name).toBe('改名项目')
    expect(renamed.description).toBe('描述文本')
    const cleared = await client.updateProject(project.id, { description: null })
    expect(cleared.description).toBeNull()

    // 列表/详情
    const projects = await client.listProjects()
    expect(projects.some((p) => p.id === project.id)).toBe(true)
    const detail = await client.getProject(project.id)
    expect(detail.id).toBe(project.id)

    // precheck：合法目录 → valid；缺 project.godot → valid:false；jail 越界（repoRoot 保护区）→ E_PATH_ESCAPED
    const okPrecheck = await client.precheckRegisterDir(fixture)
    expect(okPrecheck).toEqual({ valid: true, hasProjectGodot: true, hasPlugin: false })
    const badPrecheck = await client.precheckRegisterDir(emptyDir)
    expect(badPrecheck.valid).toBe(false)
    await expect(client.precheckRegisterDir(path.join(dir, 'protected-repo', 'inside'))).rejects.toMatchObject({
      code: 'E_PATH_ESCAPED'
    })

    // 归档（软删）→ 活跃列表过滤；详情仍可见（含 archivedAt）
    const archived = await client.archiveProject(project.id)
    expect(archived.archivedAt).not.toBeNull()
    expect((await client.listProjects()).some((p) => p.id === project.id)).toBe(false)
    expect((await client.getProject(project.id)).archivedAt).not.toBeNull()

    // 硬删除（契约层保留面）：级联校验在 projects.test.ts，这里验证通路
    await client.deleteProject(project.id)
    await expect(client.getProject(project.id)).rejects.toMatchObject({ code: 'E_PROJECT_NOT_FOUND' })
    expect(existsSync(fixture)).toBe(true) // 硬删除不动 fs（只删注册表与 threads）
    db.close()
  })

  it('全局选中项目：PUT/GET 往返 + 非法目标拒绝 + null 清除', async () => {
    const { client, db } = buildStack()
    expect(await client.getSelectedProject()).toBeNull()

    const fixture = makeFixtureProject('selected-fixture')
    const registered = await client.createProject({ mode: 'register', dir: fixture, injectPlugin: false })
    if (registered.kind !== 'registered') throw new Error('unreachable')
    const projectId = registered.project.id

    expect(await client.selectProject(projectId)).toBe(projectId)
    expect(await client.getSelectedProject()).toBe(projectId)

    // 未知项目 → E_PROJECT_NOT_FOUND；清除 → null
    await expect(client.selectProject('no-such-project')).rejects.toMatchObject({ code: 'E_PROJECT_NOT_FOUND' })
    expect(await client.selectProject(null)).toBeNull()
    expect(await client.getSelectedProject()).toBeNull()
    db.close()
  })

  it('callTool：路径/方法/信封 data 透传 + x-anfogame-session 头归属', async () => {
    const { client, db } = buildStack()
    const session = beginSession(db, 'http', 'compat')

    // 无 session：ctx.sessionId = null
    const noSession = await client.callTool('test_run', {}, null)
    expect(noSession.ok).toBe(true)
    expect(noSession.data).toEqual({ echoed: 'test_run', sessionId: null })

    // 带 session：壳带 x-anfogame-session 头 → gateway 校验 → ctx 归属
    const withSession = await client.callTool('editor_start', { projectId: 'p1' }, session.id)
    expect(withSession.ok).toBe(true)
    expect(withSession.data).toEqual({ echoed: 'editor_start', sessionId: session.id })

    // 不存在的 session id：gateway 结构化 E_BAD_REQUEST（session 校验先于 registry.execute，不入桩）
    const bad = await client.callTool('test_run', {}, 'no-such-session')
    expect(bad.ok).toBe(false)
    expect(bad.errorCode).toBe('E_BAD_REQUEST')

    expect(calls.length).toBe(2)
    db.close()
  })

  it('callToolStrict 成功透传 data；callTool 对业务错误以结构化 outcome 回传（不抛）', async () => {
    const { client, db } = buildStack()
    const strict = await client.callToolStrict('test_run', {})
    expect(strict).toEqual({ echoed: 'test_run', sessionId: null })

    // 业务错误：结构化 outcome（模型可自纠），不抛
    const outcome = await client.callTool('editor_call', {}, 'no-such-session')
    expect(outcome.ok).toBe(false)
    expect(outcome.errorCode).toBe('E_BAD_REQUEST')
    expect(outcome.errorMessage).toContain('session 不存在')
    db.close()
  })

  it('鉴权 fail-closed：token 不匹配 → 非信封 401 → E_GATEWAY_BAD_RESPONSE fail-fast', async () => {
    const { db } = buildStack()
    const badClient = new GatewayClient({
      baseUrl: 'http://test',
      token: 'wrong-token',
      fetchImpl: ((input: Request) => {
        const url = new URL(input.url)
        return buildAppWithToken('right-token', db).request(url.pathname + url.search, {
          method: input.method,
          headers: input.headers,
          body: input.body
        })
      }) as typeof fetch
    })
    await expect(badClient.listThreads()).rejects.toMatchObject({ code: 'E_GATEWAY_BAD_RESPONSE' })
    db.close()
  })
})

/** 独立 token 的 app（鉴权不匹配用例）。 */
function buildAppWithToken(token: string, db: ReturnType<typeof openDb>): ReturnType<typeof buildApp> {
  const registry = { list: () => [], has: () => false } as unknown as ToolRegistry
  const runtime = {
    cfg: { httpToken: token, repoRoot: path.join(dir, 'protected-repo') } as GatewayConfig,
    db,
    registry,
    selectedProjectId: null,
    supervisor: { status: () => ({ running: false }), getEndpoint: () => null } as unknown as EditorSupervisor
  } as Runtime
  return buildApp(runtime)
}
