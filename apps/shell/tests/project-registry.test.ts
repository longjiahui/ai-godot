/**
 * 主进程项目注册表测试（manager 页数据面）：
 * project.json 读写 / 登记零侵入 / 预检 / 端口补丁（幂等 + **真实 vendored 锚点漂移守卫**）/
 * 模板链失败路径（fail 不入库）。真实 godot import/冒烟不进自动测试（M1 既有约定）。
 * 断言口径：ServiceError.code（结构化分流语义，message 仅展示）。
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  applyPortEnvPatch,
  createProjectFromTemplate,
  createRegistryContext,
  precheckRegisterDir,
  readProjectMeta,
  registerExistingProject,
  updateProjectMeta,
  type RegistryContext
} from '../src/main/projects/registry'

const root = mkdtempSync(path.join(tmpdir(), 'anfogame-registry-test-'))
/** 保护区（R7）：ctx.appRoot 指向它（可不存在，canonical 前缀校验容忍尾部缺失）；夹具放 root 下（区外）。 */
const PROTECTED = path.join(root, 'protected-repo')
afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Windows 句柄延迟：OS 临时目录兜底
  }
})

/** 仓库根（vitest cwd = apps/shell）——真实 vendored client_configurator.gd 锚点漂移守卫用。 */
const repoRoot = path.resolve(process.cwd(), '..', '..')
const REAL_PLUGIN_ENTRY = path.join(repoRoot, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai', 'client_configurator.gd')

function makeCtx(): RegistryContext {
  const ctx = createRegistryContext(PROTECTED)
  // createRegistryContext 会从 appRoot 上跳两级推导仓库根（vendor/templates 锚定仓库根）；
  // 测试里显式覆盖为隔离目录，避免依赖真实仓库布局
  ctx.templatesDir = path.join(PROTECTED, 'templates')
  ctx.vendorPluginDir = path.join(PROTECTED, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai')
  return ctx
}

/** 配套源夹具（写入 ctx 的 templates/vendor 隔离目录，含合法补丁锚点）。 */
function makeCompanionSource(ctx: RegistryContext): void {
  mkdirSync(path.join(ctx.templatesDir, 'empty'), { recursive: true })
  writeFileSync(path.join(ctx.templatesDir, 'empty', 'project.godot'), 'config_version=5\n', 'utf-8')
  mkdirSync(path.join(ctx.vendorPluginDir), { recursive: true })
  writeFileSync(path.join(ctx.vendorPluginDir, 'plugin.cfg'), '[plugin]\n', 'utf-8')
  writeFileSync(path.join(ctx.vendorPluginDir, 'client_configurator.gd'), readFileSync(REAL_PLUGIN_ENTRY, 'utf-8'), 'utf-8')
}

function makeFixtureProject(name: string, opts?: { withPlugin?: boolean; withPatch?: boolean }): string {
  const dir = path.join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'project.godot'), 'config_version=5\n', 'utf-8')
  if (opts?.withPlugin === true) {
    mkdirSync(path.join(dir, 'addons', 'godot_ai'), { recursive: true })
    writeFileSync(path.join(dir, 'addons', 'godot_ai', 'plugin.cfg'), '[plugin]\n', 'utf-8')
    // 插件入口（未补丁形态）；withPatch = 登记链补写后的终态
    writeFileSync(
      path.join(dir, 'addons', 'godot_ai', 'client_configurator.gd'),
      'static func http_port() -> int:\n\tvar override := v4_endpoint_ports_status()\n\treturn 0\n\nstatic func ws_port() -> int:\n\tvar override := v4_endpoint_ports_status()\n\treturn 0\n',
      'utf-8'
    )
    if (opts.withPatch === true) applyPortEnvPatch(dir)
  }
  return dir
}

describe('applyPortEnvPatch（插件端口补丁）', () => {
  it('真实 vendored client_configurator.gd：锚点命中、env 分支注入、幂等（上游升级漂移守卫）', () => {
    const dir = path.join(root, 'patch-real')
    mkdirSync(path.join(dir, 'addons', 'godot_ai'), { recursive: true })
    const original = readFileSync(REAL_PLUGIN_ENTRY, 'utf-8')
    const target = path.join(dir, 'addons', 'godot_ai', 'client_configurator.gd')
    writeFileSync(target, original, 'utf-8')

    applyPortEnvPatch(dir)
    const patched = readFileSync(target, 'utf-8')
    expect(patched).toContain('GODOT_AI_HTTP_PORT')
    expect(patched).toContain('GODOT_AI_WS_PORT')
    expect(patched).toContain('static func http_port() -> int:')
    // 注入分支在 EditorSettings 读取之前（env 优先语义）
    expect(patched.indexOf('GODOT_AI_HTTP_PORT')).toBeLessThan(patched.indexOf('v4_endpoint_ports_status()'))

    // 幂等：再次补丁不变化
    applyPortEnvPatch(dir)
    expect(readFileSync(target, 'utf-8')).toBe(patched)
  })

  it('锚点漂移（伪造无锚点文件）→ E_PLUGIN_PATCH_FAILED（fail-fast 不静默产出无补丁副本）', () => {
    const dir = path.join(root, 'patch-drift')
    mkdirSync(path.join(dir, 'addons', 'godot_ai'), { recursive: true })
    writeFileSync(path.join(dir, 'addons', 'godot_ai', 'client_configurator.gd'), 'static func unrelated():\n\tpass\n', 'utf-8')
    expect(() => applyPortEnvPatch(dir)).toThrowError(
      expect.objectContaining({ code: 'E_PLUGIN_PATCH_FAILED' })
    )
  })
})

describe('project.json（元数据事实源）', () => {
  it('登记零侵入：project.json 写入 / id 随机 / 重复登记拒绝 / 未登记读取为 null', async () => {
    const ctx = makeCtx()
    const dir = makeFixtureProject('reg-zero')
    const outcome = await registerExistingProject(ctx, { dir, injectPlugin: false })
    expect(outcome.kind).toBe('registered')
    expect(outcome.project.name).toBe('reg-zero')
    expect(outcome.project.description).toBeNull()
    const meta = readProjectMeta(dir)
    expect(meta?.id).toBe(outcome.project.id)
    expect(meta?.id).not.toBe('')

    await expect(registerExistingProject(ctx, { dir, injectPlugin: false })).rejects.toMatchObject({
      code: 'E_PROJECT_EXISTS'
    })
    expect(readProjectMeta(path.join(root, 'never-registered'))).toBeNull()
  })

  it('登记含插件项目：缺端口补丁时（injectPlugin=false 亦）补写（多项目并行前提）', async () => {
    const ctx = makeCtx()
    mkdirSync(ctx.vendorPluginDir, { recursive: true })
    writeFileSync(path.join(ctx.vendorPluginDir, 'plugin.cfg'), '[plugin]\n', 'utf-8')
    const dir = makeFixtureProject('reg-plugin', { withPlugin: true })
    const pre = precheckRegisterDir(ctx, dir)
    expect(pre.hasPlugin).toBe(true)
    expect(pre.hasPortPatch).toBe(false)
    await registerExistingProject(ctx, { dir, injectPlugin: false })
    const post = precheckRegisterDir(ctx, dir)
    expect(post.hasPortPatch).toBe(true)
  })

  it('updateProjectMeta：name/description 写回；description null = 清空', async () => {
    const ctx = makeCtx()
    const dir = makeFixtureProject('meta-upd')
    await registerExistingProject(ctx, { dir, injectPlugin: false, description: '初版' })
    const updated = updateProjectMeta(dir, { name: '新名', description: null })
    expect(updated.name).toBe('新名')
    expect(updated.description).toBeNull()
  })

  it('MCP 鉴权模式：未显式设置 = undefined（走 env/默认）；写回后落盘；非法值 fail-fast', async () => {
    const ctx = makeCtx()
    const dir = makeFixtureProject('meta-auth')
    await registerExistingProject(ctx, { dir, injectPlugin: false })
    expect(readProjectMeta(dir)?.mcpAuth).toBeUndefined()

    const updated = updateProjectMeta(dir, { mcpAuth: 'required' })
    expect(updated.mcpAuth).toBe('required')
    expect(readProjectMeta(dir)?.mcpAuth).toBe('required')
    const raw = JSON.parse(readFileSync(path.join(dir, '.anfogame', 'project.json'), 'utf-8')) as { mcpAuth?: string }
    expect(raw.mcpAuth).toBe('required')

    // 非法值 = 结构化拒绝（不静默回落默认）
    const broken = path.join(dir, '.anfogame', 'project.json')
    writeFileSync(broken, JSON.stringify({ id: 'x', name: 'x', path: dir, mcpAuth: 'maybe' }), 'utf-8')
    expect(() => readProjectMeta(dir)).toThrowError(/mcpAuth/)
  })
})

describe('precheckRegisterDir', () => {
  it('非法目录 valid=false；保护区越界 E_PATH_ESCAPED', () => {
    const ctx = makeCtx()
    expect(precheckRegisterDir(ctx, path.join(root, 'no-such-dir')).valid).toBe(false)
    expect(() => precheckRegisterDir(ctx, path.join(PROTECTED, 'inside'))).toThrowError(
      expect.objectContaining({ code: 'E_PATH_ESCAPED' })
    )
  })
})

describe('createProjectFromTemplate（失败路径，真实 godot 链路不进自动测试）', () => {
  it('模板缺失 → E_TEMPLATE_MISSING', async () => {
    // 独立空保护区：templatesDir 无模板 → 启动即 fail-fast
    const ctx = createRegistryContext(path.join(root, 'protected-empty'))
    const target = path.join(root, 'tpl-target')
    mkdirSync(target, { recursive: true })
    await expect(
      createProjectFromTemplate(ctx, { name: 'x', targetPath: target, template: 'empty' })
    ).rejects.toMatchObject({ code: 'E_TEMPLATE_MISSING' })
  })

  it('目标目录已存在且非空 → E_PROJECT_EXISTS；保护区越界 → E_PATH_ESCAPED', async () => {
    const ctx = makeCtx()
    makeCompanionSource(ctx)

    const nonEmpty = path.join(root, 'non-empty-target')
    mkdirSync(nonEmpty, { recursive: true })
    writeFileSync(path.join(nonEmpty, 'stale.txt'), 'x', 'utf-8')
    await expect(
      createProjectFromTemplate(ctx, { name: 'x', targetPath: nonEmpty, template: 'empty' })
    ).rejects.toMatchObject({ code: 'E_PROJECT_EXISTS' })

    await expect(
      createProjectFromTemplate(ctx, { name: 'x', targetPath: path.join(PROTECTED, 'inside'), template: 'empty' })
    ).rejects.toMatchObject({ code: 'E_PATH_ESCAPED' })
  })

  it('创建失败（godot 缺失 → import 失败）不入库：project.json 不产出', async () => {
    const ctx = makeCtx()
    makeCompanionSource(ctx)
    const target = path.join(root, 'failed-target')
    mkdirSync(target, { recursive: true })
    // 补丁夹具含合法锚点（补丁成功）→ godotExe 不存在 → spawn 失败 → E_GODOT_MISSING，
    // 且失败不入库（project.json 不产出——fail-fast 留现场不静默清理）
    await expect(
      createProjectFromTemplate(ctx, { name: 'x', targetPath: target, template: 'empty' })
    ).rejects.toMatchObject({ code: 'E_GODOT_MISSING' })
    expect(readProjectMeta(target)).toBeNull()
  })
})
