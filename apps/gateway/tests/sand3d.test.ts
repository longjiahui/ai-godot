/**
 * sand3d 工具面测试（默认集，无 Python 依赖）：
 * fake runner 注入覆盖 schema 拒绝 / jail 监禁 / 落盘布局 / 信封映射 / 审计记账；
 * parseRunnerResult 纯函数收窄（trust boundary）；env 未就绪 fail-fast；
 * sand3d_docs 以临时 vendored 夹具覆盖（含篇目缺失 hint 与监禁）。
 * 真环境 E2E（uv + bpy + Cycles）在 sand3d.e2e.test.ts，env 门控独立（ANFOGAME_SAND3D_E2E=1）。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb, type GatewayDb } from '../src/db/client'
import { queryCalls } from '../src/db/repos'
import { ErrorCode, GatewayError } from '../src/errors'
import { parseRunnerResult, type RunnerPayload, type Sand3dRunnerRequest, type Sand3dRunnerResult } from '../src/sand3d/runner'
import type { GatewayConfig } from '../src/config'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerSand3dTools, type Sand3dToolDeps } from '../src/tools/sand3d'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-sand3d-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[sand3d.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

function freshProject(): string {
  return mkdtempSync(path.join(dir, 'proj-'))
}

function makeCtx(projectPath: string, envDir: string): { ctx: ToolContext; db: GatewayDb } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  const cfg = { sand3dEnvDir: envDir, sand3dTimeoutMs: 1000 } as GatewayConfig
  return { ctx: { cfg, db, sessionId: null, source: 'http' as const, unauthenticated: false, activeProject: { id: 'p1', path: projectPath } }, db }
}

function makeRegistry(deps?: Sand3dToolDeps): ToolRegistry {
  const reg = new ToolRegistry()
  registerSand3dTools(reg, deps)
  return reg
}

const PROGRAM = 'import sand3d as s3d\n\ndef build():\n    return s3d.box("b", 80, 40, 6)\n'

/** fake runner：记录请求并返回形状正确的成功结果（可覆写行为）。 */
function fakeRunner(overrides: Partial<{ behavior: (req: Sand3dRunnerRequest) => Sand3dRunnerResult }> = {}): {
  deps: Sand3dToolDeps
  calls: Sand3dRunnerRequest[]
} {
  const calls: Sand3dRunnerRequest[] = []
  return {
    calls,
    deps: {
      runRunner: async (cfg, req) => {
        void cfg
        calls.push(req)
        if (overrides.behavior !== undefined) return overrides.behavior(req)
        return {
          name: req.name,
          exports: req.formats.map((f) => ({ format: f, path: path.join(req.outDir, `${req.name}.${f}`), bytes: 123 })),
          preview: req.render ? { path: req.previewPath, renderer: 'cycles' } : null,
          durationMs: 5
        }
      }
    }
  }
}

describe('sand3d_run schema 拒绝', () => {
  const cases: { label: string; args: Record<string, unknown> }[] = [
    { label: '缺 name', args: { program: PROGRAM } },
    { label: 'program/programPath 双缺', args: { name: 'robot' } },
    { label: 'program/programPath 双传', args: { name: 'robot', program: PROGRAM, programPath: 'assets/3d/robot.py' } },
    { label: 'dir 绝对路径', args: { name: 'robot', program: PROGRAM, dir: 'C:/evil' } },
    { label: 'name 非法字符', args: { name: 'Robot', program: PROGRAM } },
    { label: 'name 点号（穿越味）', args: { name: 'a.b', program: PROGRAM } },
    { label: 'formats 非白名单', args: { name: 'robot', program: PROGRAM, formats: ['usda'] } },
    { label: 'program 超长', args: { name: 'robot', program: 'x'.repeat(200_001) } }
  ]
  it.each(cases)('%s → E_BAD_REQUEST', async ({ label, args }) => {
    void label
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry().execute(ctx, 'sand3d_run', args)
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe('E_BAD_REQUEST')
    db.close()
  })
})

describe('sand3d_run jail 监禁', () => {
  it('programPath 越界 → E_PATH_ESCAPED', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry().execute(ctx, 'sand3d_run', { name: 'x1', programPath: '../outside.py' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.PathEscaped)
    db.close()
  })

  it('dir 越界 .. → E_PATH_ESCAPED（jail 层拦截；schema 粗校验不拦相对 `..`）', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry().execute(ctx, 'sand3d_run', { name: 'x3', program: PROGRAM, dir: '../escaped' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.PathEscaped)
    db.close()
  })

  it('dir 落保留目录 .anfogame → E_PATH_ESCAPED', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry().execute(ctx, 'sand3d_run', { name: 'x2', program: PROGRAM, dir: '.anfogame/steal' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.PathEscaped)
    db.close()
  })
})

describe('sand3d_run 成功路径（fake runner）', () => {
  it('program 落盘 SSOT + 请求装配 + 项目相对路径映射 + .gdignore 兜底', async () => {
    const proj = freshProject()
    const { calls, deps } = fakeRunner()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry(deps).execute(ctx, 'sand3d_run', { name: 'robot', program: PROGRAM })
    expect(rec.ok).toBe(true)

    // 程序落盘（内容一致）
    const progAbs = path.join(proj, 'assets', '3d', 'robot.py')
    expect(readFileSync(progAbs, 'utf-8')).toBe(PROGRAM)

    // fake runner 收到的装配
    expect(calls).toHaveLength(1)
    const req = calls[0] as Sand3dRunnerRequest
    expect(req.name).toBe('robot')
    expect(req.programPath).toBe(progAbs)
    expect(req.outDir).toBe(path.join(proj, 'assets', '3d'))
    expect(req.formats).toEqual(['glb'])
    expect(req.render).toBe(true)
    expect(req.previewPath).toBe(path.join(proj, '.anfogame', 'sand3d', 'robot.png'))

    // 响应 = 项目相对正斜杠路径
    const data = rec.data as { programPath: string; exports: { path: string }[]; preview: { path: string; renderer: string } }
    expect(data.programPath).toBe('assets/3d/robot.py')
    expect(data.exports[0]?.path).toBe('assets/3d/robot.glb')
    expect(data.preview?.path).toBe('.anfogame/sand3d/robot.png')
    expect(data.preview?.renderer).toBe('cycles')

    // .gdignore 兜底（挡 Godot 导入元数据区）
    expect(existsSync(path.join(proj, '.anfogame', '.gdignore'))).toBe(true)
    db.close()
  })

  it('render=false：不产预览；formats/dir 自定义生效', async () => {
    const proj = freshProject()
    const { calls, deps } = fakeRunner()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry(deps).execute(ctx, 'sand3d_run', {
      name: 'gear',
      program: PROGRAM,
      dir: 'assets/models',
      formats: ['obj', 'stl'],
      render: false
    })
    expect(rec.ok).toBe(true)
    const req = calls[0] as Sand3dRunnerRequest
    expect(req.render).toBe(false)
    expect(req.formats).toEqual(['obj', 'stl'])
    expect(req.outDir).toBe(path.join(proj, 'assets', 'models'))
    const data = rec.data as { preview: unknown; exports: { format: string }[] }
    expect(data.preview).toBeNull()
    expect(data.exports.map((e) => e.format)).toEqual(['obj', 'stl'])
    db.close()
  })

  it('programPath 重跑已有程序（不重传源码）', async () => {
    const proj = freshProject()
    const { calls, deps } = fakeRunner()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const reg = makeRegistry(deps)
    mkdirSync(path.join(proj, 'assets', '3d'), { recursive: true })
    writeFileSync(path.join(proj, 'assets', '3d', 'robot.py'), PROGRAM, 'utf-8')
    const rec = await reg.execute(ctx, 'sand3d_run', { name: 'robot', programPath: 'assets/3d/robot.py' })
    expect(rec.ok).toBe(true)
    const req = calls[0] as Sand3dRunnerRequest
    expect(req.programPath).toBe(path.join(proj, 'assets', '3d', 'robot.py'))
    db.close()
  })

  it('programPath 指向不存在文件 → E_BAD_REQUEST；非 .py → E_BAD_REQUEST', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const reg = makeRegistry()
    const miss = await reg.execute(ctx, 'sand3d_run', { name: 'robot', programPath: 'assets/3d/ghost.py' })
    expect(miss.errorCode).toBe(ErrorCode.BadRequest)
    const ext = await reg.execute(ctx, 'sand3d_run', { name: 'robot', programPath: 'assets/3d/robot.txt' })
    expect(ext.errorCode).toBe(ErrorCode.BadRequest)
    db.close()
  })

  it('runner 程序失败 → E_SAND3D_PROGRAM_FAILED（traceback 尾部并入 message）+ 审计记账', async () => {
    const proj = freshProject()
    const { deps } = fakeRunner({
      behavior: () => {
        throw new GatewayError(ErrorCode.Sand3dProgramFailed, 'build() 抛错：ValueError: boom', {
          tracebackTail: 'Traceback (most recent call last):\n  File "robot.py", line 3'
        })
      }
    })
    const { ctx, db } = makeCtx(proj, path.join(dir, 'env-missing'))
    const rec = await makeRegistry(deps).execute(ctx, 'sand3d_run', { name: 'robot', program: PROGRAM })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.Sand3dProgramFailed)
    expect(rec.errorMessage).toContain('ValueError: boom')
    expect(rec.errorMessage).toContain('robot.py') // traceback 尾部并入 message（M2 教训）
    const rows = queryCalls(db, { limit: 10 })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.ok).toBe(false)
    expect(rows[0]?.errorCode).toBe(ErrorCode.Sand3dProgramFailed)
    db.close()
  })
})

describe('sand3d 环境就绪检查（真实 resolveSand3dEnv）', () => {
  it('env 缺失 → E_SAND3D_ENV_MISSING（带 setup 指引），不落 fake', async () => {
    const proj = freshProject()
    const envDir = path.join(dir, 'env-empty')
    mkdirSync(envDir, { recursive: true })
    const { ctx, db } = makeCtx(proj, envDir)
    const rec = await makeRegistry().execute(ctx, 'sand3d_run', { name: 'robot', program: PROGRAM })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.Sand3dEnvMissing)
    expect(rec.errorMessage).toContain('sand3d:setup')
    db.close()
  })
})

describe('sand3d_docs（临时 vendored 夹具）', () => {
  function makeDocsEnv(): string {
    const envDir = path.join(dir, `docs-env-${Math.random().toString(36).slice(2)}`)
    mkdirSync(path.join(envDir, 'docs', 'guides'), { recursive: true })
    writeFileSync(path.join(envDir, 'docs', 'api.md'), 'API CONTENT: every verb signature', 'utf-8')
    writeFileSync(path.join(envDir, 'docs', 'guidelines.md'), 'GUIDELINES CONTENT: eight rules', 'utf-8')
    writeFileSync(path.join(envDir, 'docs', 'guides', 'index.md'), 'GUIDES INDEX: water, trees-vegetation', 'utf-8')
    writeFileSync(path.join(envDir, 'docs', 'guides', 'water.md'), 'GUIDE WATER CONTENT', 'utf-8')
    return envDir
  }

  it('topic=api / guidelines / guides 索引与单篇', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, makeDocsEnv())
    const reg = makeRegistry()
    const api = await reg.execute(ctx, 'sand3d_docs', { topic: 'api' })
    expect(api.ok).toBe(true)
    expect((api.data as { content: string }).content).toContain('every verb signature')
    const g = await reg.execute(ctx, 'sand3d_docs', { topic: 'guides' })
    expect((g.data as { content: string }).content).toContain('GUIDES INDEX')
    const water = await reg.execute(ctx, 'sand3d_docs', { topic: 'guides', guide: 'water' })
    expect((water.data as { content: string }).content).toBe('GUIDE WATER CONTENT')
    db.close()
  })

  it('篇目缺失 → E_SAND3D_DOCS_MISSING（message 带可选篇目）', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, makeDocsEnv())
    const rec = await makeRegistry().execute(ctx, 'sand3d_docs', { topic: 'guides', guide: 'lava' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.Sand3dDocsMissing)
    expect(rec.errorMessage).toContain('water')
    db.close()
  })

  it('guide 穿越味输入 → schema 拒绝 E_BAD_REQUEST', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj, makeDocsEnv())
    const rec = await makeRegistry().execute(ctx, 'sand3d_docs', { topic: 'guides', guide: '../evil' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.BadRequest)
    db.close()
  })
})

describe('parseRunnerResult（trust boundary 收窄）', () => {
  const okPayload: RunnerPayload = {
    ok: true,
    name: 'robot',
    exports: [{ format: 'glb', path: 'C:/p/robot.glb', bytes: 10 }],
    preview: { path: 'C:/p/robot.png', renderer: 'cycles' }
  }
  it('合法 ok / err 载荷', () => {
    expect(parseRunnerResult(okPayload)).toEqual(okPayload)
    expect(parseRunnerResult({ ok: false, error: 'boom', tracebackTail: 'T' })).toEqual({
      ok: false,
      error: 'boom',
      tracebackTail: 'T'
    })
  })
  it.each([
    ['非对象', 'nope'],
    ['null', null],
    ['缺 ok', { name: 'r' }],
    ['ok:true 缺 exports', { ok: true, name: 'r' }],
    ['exports 元素缺字段', { ok: true, name: 'r', exports: [{ format: 'glb' }], preview: null }],
    ['preview 形状错', { ok: true, name: 'r', exports: [], preview: { path: 1 } }],
    ['err 缺 error', { ok: false }]
  ])('%s → null', (_label, payload) => {
    void _label
    expect(parseRunnerResult(payload)).toBeNull()
  })
})
