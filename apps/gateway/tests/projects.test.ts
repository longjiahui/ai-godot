/**
 * 项目管理 HTTP 面 + 全局选中缺省解析集成测试：
 * register/update/archive/delete 级联/precheck/列表过滤 + editor_start 缺省 projectId 解析
 * （resolveToolProjectId 单点语义）。模板/空项目的真实 godot 链路不进自动测试（M1 既有约定）。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { openDb } from '../src/db/client'
import { chatThreads } from '../src/db/schema'
import { createChatThread, beginSession, createProject, getProject, getSession, listSessions, queryCalls } from '../src/db/repos'
import { buildApp } from '../src/http/app'
import { ErrorCode, GatewayError, type Envelope } from '../src/errors'
import { enableGodotAiInProjectGodot } from '../src/godot/project'
import { resolveToolProjectId } from '../src/tools/project-scope'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerCoreTools } from '../src/tools/definitions'
import { registerEditorTools } from '../src/tools/editor'
import type { GatewayConfig } from '../src/config'
import type { Runtime } from '../src/runtime'
import type { EditorSupervisor } from '../src/editor/supervisor'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-gw-projects-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[projects.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

const TOKEN = 'projects-token'
const REPO_ROOT = path.join(dir, 'protected-repo') // 保护区（不存在即可，canonicalize 回退处理）

function makeFixtureProject(name: string, opts?: { withPlugin?: boolean }): string {
  const dirPath = path.join(dir, name)
  mkdirSync(dirPath, { recursive: true })
  writeFileSync(path.join(dirPath, 'project.godot'), 'config_version=5\n', 'utf-8')
  if (opts?.withPlugin === true) {
    mkdirSync(path.join(dirPath, 'addons', 'godot_ai'), { recursive: true })
    writeFileSync(path.join(dirPath, 'addons', 'godot_ai', 'plugin.cfg'), '[plugin]\n', 'utf-8')
  }
  return dirPath
}

function buildTestApp(): { app: ReturnType<typeof buildApp>; db: ReturnType<typeof openDb> } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  const runtime = {
    cfg: { httpToken: TOKEN, repoRoot: REPO_ROOT } as GatewayConfig,
    db,
    registry: { list: () => [], has: () => false } as unknown as Runtime['registry'],
    selectedProjectId: null as string | null,
    supervisor: {
      status: () => ({ running: false }),
      getEndpoint: () => null
    } as unknown as EditorSupervisor
  } as Runtime
  return { app: buildApp(runtime), db }
}

function authed(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers)
  headers.set('authorization', `Bearer ${TOKEN}`)
  return { ...init, headers }
}

async function readEnvelope(res: Response): Promise<Envelope<unknown>> {
  expect(res.status).toBe(200)
  return (await res.json()) as Envelope<unknown>
}

describe('项目 HTTP 面', () => {
  it('register：零侵入登记 / name 缺省目录名 / 重复路径与缺 project.godot 拒绝 / 相对路径校验拒绝', async () => {
    const { app, db } = buildTestApp()
    const fixture = makeFixtureProject('reg-fixture')

    const created = (await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: fixture, injectPlugin: false }) }))
    )) as Extract<Envelope<{ kind: string; project: { id: string; name: string; description: null; archivedAt: null; path: string } }>, { c: 0 }>
    expect(created.data.kind).toBe('registered')
    expect(created.data.project.name).toBe('reg-fixture')
    expect(created.data.project.path).toBe(path.resolve(fixture))
    expect(created.data.project.description).toBeNull()

    const dup = await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: fixture, injectPlugin: false }) }))
    )
    expect(dup.c).toBe(ErrorCode.ProjectExists)

    const emptyDir = path.join(dir, 'reg-empty')
    mkdirSync(emptyDir, { recursive: true })
    const noGodot = await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: emptyDir, injectPlugin: false }) }))
    )
    expect(noGodot.c).toBe(ErrorCode.ProjectInvalid)

    const relative = await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: 'relative/dir', injectPlugin: false }) }))
    )
    expect(relative.c).toBe(ErrorCode.BadRequest)

    // jail：目标落入保护区（repoRoot）→ E_PATH_ESCAPED
    const escaped = await readEnvelope(
      await app.request(
        '/projects',
        authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: path.join(REPO_ROOT, 'x'), injectPlugin: false }) })
      )
    )
    expect(escaped.c).toBe(ErrorCode.PathEscaped)
    db.close()
  })

  it('update / archive / delete 级联 / 列表过滤与排序 / precheck', async () => {
    const { app, db } = buildTestApp()
    const fixtureA = makeFixtureProject('lifecycle-a')
    const fixtureB = makeFixtureProject('lifecycle-b')

    const regA = (await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', name: '项目A', dir: fixtureA, injectPlugin: false }) }))
    )) as Extract<Envelope<{ kind: string; project: { id: string } }>, { c: 0 }>
    const regB = (await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', name: '项目B', dir: fixtureB, injectPlugin: false }) }))
    )) as Extract<Envelope<{ kind: string; project: { id: string } }>, { c: 0 }>
    const idA = regA.data.project.id
    const idB = regB.data.project.id

    // PATCH：name/description；空 patch 拒绝；未知 id → E_PROJECT_NOT_FOUND
    const updated = (await readEnvelope(
      await app.request(`/projects/${idA}`, authed({ method: 'PATCH', body: JSON.stringify({ description: '这是描述' }) }))
    )) as Extract<Envelope<{ description: string }>, { c: 0 }>
    expect(updated.data.description).toBe('这是描述')
    const cleared = (await readEnvelope(
      await app.request(`/projects/${idA}`, authed({ method: 'PATCH', body: JSON.stringify({ description: null }) }))
    )) as Extract<Envelope<{ description: unknown }>, { c: 0 }>
    expect(cleared.data.description).toBeNull()
    const emptyPatch = await readEnvelope(await app.request(`/projects/${idA}`, authed({ method: 'PATCH', body: '{}' })))
    expect(emptyPatch.c).toBe(ErrorCode.BadRequest)
    const missing = await readEnvelope(await app.request('/projects/no-such', authed({ method: 'GET' })))
    expect(missing.c).toBe(ErrorCode.ProjectNotFound)

    // A 上建一个 thread（repo 层，绕开 godot 链）→ 硬删项目级联删 thread、session 悬挂保留
    const thread = createChatThread(db, { title: '待级联', sessionId: beginSession(db, 'http', 'cascade').id, projectId: idA })
    const del = await readEnvelope(await app.request(`/projects/${idA}`, authed({ method: 'DELETE' })))
    expect(del.c).toBe(0)
    expect(() => getProject(db, idA)).toThrow()
    expect(() => getChatThreadRow(db, thread.id)).toThrow()
    expect(listSessions(db, 10)).toHaveLength(1) // session 行悬挂保留（记账不丢）

    // B 归档：archivedAt 置位；活跃列表过滤；includeArchived=true 可见
    const archived = (await readEnvelope(await app.request(`/projects/${idB}/archive`, authed({ method: 'POST' })))) as Extract<
      Envelope<{ archivedAt: string | null }>,
      { c: 0 }
    >
    expect(archived.data.archivedAt).not.toBeNull()
    const active = (await readEnvelope(await app.request('/projects', authed({ method: 'GET' })))) as Extract<
      Envelope<{ projects: unknown[] }>,
      { c: 0 }
    >
    expect(active.data.projects).toHaveLength(0)
    const withArchived = (await readEnvelope(
      await app.request('/projects?includeArchived=true', authed({ method: 'GET' }))
    )) as Extract<Envelope<{ projects: Array<{ id: string }> }>, { c: 0 }>
    expect(withArchived.data.projects.map((p) => p.id)).toEqual([idB])

    // precheck：合法 / 缺 project.godot / 保护区越界
    const okPre = (await readEnvelope(
      await app.request(`/projects/register-precheck?dir=${encodeURIComponent(fixtureA)}`, authed({ method: 'GET' }))
    )) as Extract<Envelope<{ valid: boolean; hasProjectGodot: boolean; hasPlugin: boolean }>, { c: 0 }>
    expect(okPre.data).toEqual({ valid: true, hasProjectGodot: true, hasPlugin: false })
    const badPre = (await readEnvelope(
      await app.request(`/projects/register-precheck?dir=${encodeURIComponent(path.join(REPO_ROOT, 'y'))}`, authed({ method: 'GET' }))
    )) as Extract<Envelope<unknown>, { c: string }>
    expect(badPre.c).toBe(ErrorCode.PathEscaped)

    // 幂等归档：再归档不抛
    const again = await readEnvelope(await app.request(`/projects/${idB}/archive`, authed({ method: 'POST' })))
    expect(again.c).toBe(0)
    db.close()
  })

  it('register 注入路径：injectPlugin=true 缺 vendored 插件源 → E_VENDOR_MISSING（真实复制链不进自动测试）', async () => {
    const { app, db } = buildTestApp()
    const fixture = makeFixtureProject('inject-fixture')
    const injected = await readEnvelope(
      await app.request(
        '/projects',
        authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: fixture, injectPlugin: true }) })
      )
    )
    // 测试环境无 vendored 插件（cfg.vendorPluginDir 未配置到真实 vendor 目录）→ fail-fast 暴露
    expect(injected.c).toBe(ErrorCode.VendorMissing)
    db.close()
  })

  it('enableGodotAiInProjectGodot：追加段 / 合并已有 enabled / 幂等', () => {
    const base = makeFixtureProject('pg-ini')
    const file = path.join(base, 'project.godot')
    writeFileSync(file, 'config_version=5\n\n[application]\n\nconfig/name="X"\n', 'utf-8')
    enableGodotAiInProjectGodot(base)
    let text = readText(file)
    expect(text).toContain('[editor_plugins]')
    expect(text).toContain('res://addons/godot_ai/plugin.cfg')

    // 合并：已有 enabled 行含其他插件
    writeFileSync(
      file,
      'config_version=5\n\n[editor_plugins]\n\nenabled=PackedStringArray("res://addons/other/plugin.cfg")\n',
      'utf-8'
    )
    enableGodotAiInProjectGodot(base)
    text = readText(file)
    expect(text).toContain('"res://addons/other/plugin.cfg"')
    expect(text).toContain('"res://addons/godot_ai/plugin.cfg"')
    expect(text.indexOf('other/plugin.cfg')).toBeLessThan(text.indexOf('godot_ai/plugin.cfg'))

    // 幂等：再次执行不再变化
    const before = text
    enableGodotAiInProjectGodot(base)
    expect(readText(file)).toBe(before)
  })
})

describe('resolveToolProjectId（editor_start / test_run 缺省解析单点）', () => {
  function ctxOf(selectedProjectId: string | null): ToolContext {
    return { cfg: {} as GatewayConfig, db: undefined as never, sessionId: null, source: 'http', selectedProjectId }
  }

  it('显式入参优先；缺省取选中；双无 → E_PROJECT_NOT_SELECTED', () => {
    expect(resolveToolProjectId(ctxOf('selected-1'), 'explicit-1')).toBe('explicit-1')
    expect(resolveToolProjectId(ctxOf('selected-1'), undefined)).toBe('selected-1')
    for (const explicit of [undefined, '']) {
      try {
        resolveToolProjectId(ctxOf(null), explicit)
        throw new Error('应当抛出 E_PROJECT_NOT_SELECTED')
      } catch (e) {
        expect(e).toBeInstanceOf(GatewayError)
        expect((e as GatewayError).code).toBe(ErrorCode.ProjectNotSelected)
      }
    }
  })

  it('editor_start 缺省 projectId 解析 + 成功记账绑定选中项目', async () => {
    const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
    const fixture = makeFixtureProject('scope-fixture')
    const project = await createProject(db, { name: 'scope', path: fixture })

    const registry = new ToolRegistry()
    const startedWith: string[] = []
    const supervisorStub = {
      start: async (project: { id: string }) => {
        startedWith.push(project.id)
        return { readiness: 'ready' }
      },
      stop: async () => ({ stopped: true }),
      status: () => ({ running: false }),
      call: async () => ({})
    } as unknown as EditorSupervisor
    const runtime = { cfg: {} as GatewayConfig, db, registry, supervisor: supervisorStub, selectedProjectId: project.id } as Runtime
    registerCoreTools(registry)
    registerEditorTools(registry, runtime)

    const session = beginSession(db, 'http', 'scope-test')
    const ctx: ToolContext = { cfg: {} as GatewayConfig, db, sessionId: session.id, source: 'http', selectedProjectId: project.id }
    const rec = await registry.execute(ctx, 'editor_start', {})
    expect(rec.ok).toBe(true)
    expect(startedWith).toEqual([project.id])

    // 记账绑定：session.projectId 回填为缺省解析出的选中项目
    const bound = getSession(db, session.id)
    expect(bound?.projectId).toBe(project.id)
    const audit = queryCalls(db, { limit: 10 })
    expect(audit).toHaveLength(1)
    expect(audit[0]!.tool).toBe('editor_start')
    db.close()
  })

  it('活跃项目约束：listProjects 过滤归档；选中/建会话面按未归档校验（getActiveProject）', async () => {
    const { app, db } = buildTestApp()
    const fixture = makeFixtureProject('active-fixture')
    const reg = (await readEnvelope(
      await app.request('/projects', authed({ method: 'POST', body: JSON.stringify({ mode: 'register', dir: fixture, injectPlugin: false }) }))
    )) as Extract<Envelope<{ kind: string; project: { id: string } }>, { c: 0 }>
    const projectId = reg.data.project.id
    await readEnvelope(await app.request(`/projects/${projectId}/archive`, authed({ method: 'POST' })))

    // 已归档项目不可被选中（选中态是 MCP 缺省目标，指向无效项目即拒）
    const select = await readEnvelope(
      await app.request('/selected-project', authed({ method: 'PUT', body: JSON.stringify({ projectId }) }))
    )
    expect(select.c).toBe(ErrorCode.ProjectInvalid)
    // 已归档项目不可建会话
    const thread = await readEnvelope(
      await app.request('/chat-threads', authed({ method: 'POST', body: JSON.stringify({ projectId }) }))
    )
    expect(thread.c).toBe(ErrorCode.ProjectInvalid)
    db.close()
  })
})

function getChatThreadRow(db: ReturnType<typeof openDb>, id: string): unknown {
  const row = db.orm.select().from(chatThreads).where(eq(chatThreads.id, id)).get()
  if (!row) throw new Error('thread 不存在')
  return row
}

function readText(file: string): string {
  return readFileSync(file, 'utf-8')
}
