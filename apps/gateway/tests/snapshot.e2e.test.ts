/**
 * snapshot / game_frame 真环境 E2E（门控独立层，对标「付费/重依赖链路显式触发、永不进默认测试集」）：
 * 仅 ANFOGAME_SNAPSHOT_E2E=1 时运行；前置 = 本机 Godot（仓库 tools/godot，cfg 默认解析）。
 *
 * Part A viewer 快照：临时项目 + Polygon2D 2D 场景 / 手工最小 GLB（headless --import 后
 *   snapshot_asset）→ 真实渲染 PNG（签名 + IHDR 尺寸 + 体量断言）。
 * Part B game_frame 全栈：临时项目注入 vendored godot-ai 插件 + 端口补丁（补丁实现 SSOT =
 *   apps/shell/src/main/projects/registry.ts applyPortEnvPatch；跨 app 导入不可用，此处为
 *   测试夹具复刻，锚点漂移时 fail-fast 同款）→ buildRuntime 直驱 registry（不经 MCP）→
 *   editor_start → open_scene → game_frame → editor_stop。R2 实验同链（2026-12-04 首证）。
 */

import { describe, expect, it } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRuntime, type Runtime } from '../src/runtime'
import { serveGatewayHttp } from '../src/http/server'
import { openDb, type GatewayDb } from '../src/db/client'
import type { GatewayConfig } from '../src/config'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerSnapshotTools } from '../src/tools/snapshot'

const gated = process.env.ANFOGAME_SNAPSHOT_E2E === '1'
const d = gated ? describe : describe.skip

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const vendorPluginDir = path.join(repoRoot, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai')

/* ----------------------------- Part A 夹具 ----------------------------- */

/** 手工最小 GLB（单三角 + 顶点色；与调研 PoC 同款，离线确定性）。 */
function buildMinimalGlb(): Buffer {
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'e2e' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Tri' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }], name: 'Mesh' }],
    materials: [{ name: 'Mat', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.35, 0.25, 1.0], metallicFactor: 0.0, roughnessFactor: 1.0 } }],
    buffers: [{ byteLength: 96 }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 48 },
      { buffer: 0, byteOffset: 84, byteLength: 12 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.5, -0.5, 0.0], max: [0.5, 0.5, 0.0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' }
    ]
  })
  let jsonBytes = Buffer.from(json, 'ascii')
  const pad = (4 - (jsonBytes.length % 4)) % 4
  if (pad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)])
  const bin = Buffer.alloc(96)
  bin.writeFloatLE(-0.5, 0)
  bin.writeFloatLE(-0.5, 4)
  bin.writeFloatLE(0, 8)
  bin.writeFloatLE(0.5, 12)
  bin.writeFloatLE(-0.5, 16)
  bin.writeFloatLE(0, 20)
  bin.writeFloatLE(0, 24)
  bin.writeFloatLE(0.5, 28)
  bin.writeFloatLE(0, 32)
  for (const [i, v] of [1.0, 0.4, 0.3, 1.0, 1.0, 0.4, 0.3, 1.0, 1.0, 0.4, 0.3, 1.0].entries()) bin.writeFloatLE(v, 36 + i * 4)
  bin.writeUInt32LE(0, 84)
  bin.writeUInt32LE(1, 88)
  bin.writeUInt32LE(2, 92)
  const header = Buffer.alloc(12)
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(total, 8)
  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(jsonBytes.length, 0)
  jsonHeader.writeUInt32LE(0x4e4f534a, 4)
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(bin.length, 0)
  binHeader.writeUInt32LE(0x004e4942, 4)
  return Buffer.concat([header, jsonHeader, jsonBytes, binHeader, bin])
}

function assertRealPng(p: string, minBytes: number): { width: number; height: number } {
  const buf = readFileSync(p)
  expect(buf.length).toBeGreaterThan(minBytes)
  expect(buf[0]).toBe(0x89)
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG')
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR')
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function makeCtx(db: GatewayDb, projectPath: string): ToolContext {
  const cfg = {
    activeProjectPath: projectPath,
    godotExe: path.join(repoRoot, 'tools', 'godot', 'Godot_v4.7.2-stable_win64.exe')
  } as GatewayConfig
  return { cfg, db, sessionId: null, source: 'http' as const, unauthenticated: false, activeProject: { id: 'p1', path: projectPath } }
}

d('snapshot viewer 真环境 E2E', () => {
  it('snapshot_scene：Polygon2D 2D 场景 → 真实渲染 PNG（含 image 载荷）', async () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'anfogame-snap-e2e-'))
    try {
      writeFileSync(path.join(proj, 'project.godot'), 'config_version=5\n\n[application]\nconfig/name="snap-e2e"\n')
      mkdirSync(path.join(proj, 'scenes'), { recursive: true })
      writeFileSync(
        path.join(proj, 'scenes', 'flat.tscn'),
        // ColorRect = viewer 2D 取景覆盖类型（Control 分支）；无相机 → 内容包围盒 zoom-to-fit
        '[gd_scene format=3]\n\n[node name="Root" type="Control"]\n\n[node name="Rect" type="ColorRect" parent="."]\noffset_right = 200.0\noffset_bottom = 150.0\ncolor = Color(0.9, 0.4, 0.2, 1)\n'
      )
      const db = openDb(path.join(proj, '.anfogame-e2e.db'))
      const reg = new ToolRegistry()
      registerSnapshotTools(reg)
      const rec = await reg.execute(makeCtx(db, proj), 'snapshot_scene', { scenePath: 'scenes/flat.tscn', maxResolution: 512 })
      expect(rec.ok).toBe(true)
      const data = rec.data as { path: string; width: number; height: number; bytes: number; image: { data: string } | null }
      const dims = assertRealPng(path.join(proj, data.path), 300)
      expect(dims.width).toBeGreaterThan(0)
      expect(data.image?.data.length ?? 0).toBeGreaterThan(300)
      db.close()
    } finally {
      try {
        rmSync(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch (e) {
        console.warn(`[snapshot.e2e] 临时目录清理失败（OS 兜底）: ${proj}`, e instanceof Error ? e.message : String(e))
      }
    }
  }, 120_000)

  it('snapshot_asset：手工 GLB（headless 导入后）→ 3D 渲染 PNG', async () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'anfogame-snap-e2e-'))
    try {
      writeFileSync(path.join(proj, 'project.godot'), 'config_version=5\n\n[application]\nconfig/name="snap-e2e"\n')
      mkdirSync(path.join(proj, 'assets'), { recursive: true })
      writeFileSync(path.join(proj, 'assets', 'tri.glb'), buildMinimalGlb())
      // headless 导入（资产预检要求的 .import 与缓存由这一步产出）
      const { runGodot } = await import('../src/godot/bin')
      const godotExe = path.join(repoRoot, 'tools', 'godot', 'Godot_v4.7.2-stable_win64.exe')
      const imp = await runGodot(godotExe, ['--headless', '--import', '--path', proj], { timeoutMs: 120_000 })
      expect(imp.code).toBe(0)
      expect(existsSync(path.join(proj, 'assets', 'tri.glb.import'))).toBe(true)

      const db = openDb(path.join(proj, '.anfogame-e2e.db'))
      const reg = new ToolRegistry()
      registerSnapshotTools(reg)
      const rec = await reg.execute(makeCtx(db, proj), 'snapshot_asset', { assetPath: 'assets/tri.glb', maxResolution: 512 })
      expect(rec.ok).toBe(true)
      const data = rec.data as { path: string; image: { data: string } | null }
      assertRealPng(path.join(proj, data.path), 300)
      expect(data.image).not.toBeNull()
      db.close()
    } finally {
      try {
        rmSync(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch (e) {
        console.warn(`[snapshot.e2e] 临时目录清理失败（OS 兜底）: ${proj}`, e instanceof Error ? e.message : String(e))
      }
    }
  }, 180_000)
})

/* ----------------------------- Part B 夹具 ----------------------------- */

const PATCH_MARKER = 'ANFOGAME_PORT_ENV_PATCH'
const ENV_PATCH_HTTP =
  '\tvar env_port := OS.get_environment("GODOT_AI_HTTP_PORT")\n' +
  '\tif env_port != "":\n' +
  '\t\tvar parsed_env_port := int(env_port)\n' +
  '\t\tif parsed_env_port >= 1024 and parsed_env_port <= 65535:\n' +
  '\t\t\treturn parsed_env_port\n'
const ENV_PATCH_WS =
  '\tvar env_port := OS.get_environment("GODOT_AI_WS_PORT")\n' +
  '\tif env_port != "":\n' +
  '\t\tvar parsed_env_port := int(env_port)\n' +
  '\t\tif parsed_env_port >= 1024 and parsed_env_port <= 65535:\n' +
  '\t\t\treturn parsed_env_port\n'
const RE_ANCHOR_HTTP = /(static func http_port\(\) -> int:\r?\n)(\tvar override := v4_endpoint_ports_status\(\))/
const RE_ANCHOR_WS = /(static func ws_port\(\) -> int:\r?\n)(\tvar override := v4_endpoint_ports_status\(\))/

/** 端口补丁复刻（SSOT = apps/shell registry.applyPortEnvPatch；跨 app 导入不可用的测试夹具）。 */
function applyPortEnvPatch(pluginDir: string): void {
  const file = path.join(pluginDir, 'client_configurator.gd')
  const text = readFileSync(file, 'utf-8')
  if (text.includes(PATCH_MARKER)) return
  if (!RE_ANCHOR_HTTP.test(text) || !RE_ANCHOR_WS.test(text)) {
    throw new Error(`插件端口读取锚点漂移（上游升级？）: ${file}`)
  }
  writeFileSync(
    file,
    // GDScript 注释是 # 不是 //（// 会让 preload 该文件的 plugin.gd 整体静默装死——实测教训）
    text.replace(RE_ANCHOR_HTTP, `$1\t# ${PATCH_MARKER}\n${ENV_PATCH_HTTP}$2`).replace(RE_ANCHOR_WS, `$1\t# ${PATCH_MARKER}\n${ENV_PATCH_WS}$2`),
    'utf-8'
  )
}

const MAIN_TSCN = `[gd_scene load_steps=2 format=3]

[sub_resource type="BoxMesh" id="BoxMesh_e2e"]
size = Vector3(1, 1, 1)

[node name="Main" type="Node3D"]

[node name="Box" type="MeshInstance3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 0)
mesh = SubResource("BoxMesh_e2e")

[node name="Cam" type="Camera3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 3)

[node name="Sun" type="DirectionalLight3D" parent="."]
rotation = Vector3(-0.785, 0.524, 0)
`

d('game_frame 全栈真环境 E2E', () => {
  it('editor_start → open_scene → game_frame → editor_stop（headless 编辑器 + project_run 捕获）', async () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'anfogame-gf-e2e-'))
    let runtime: Runtime | null = null
    let httpServer: ReturnType<typeof serveGatewayHttp> | null = null
    try {
      // 临时项目：插件注入 + 端口补丁 + 主场景（R2 实验同款最小 3D 场景）
      writeFileSync(
        path.join(proj, 'project.godot'),
        'config_version=5\n\n[application]\nconfig/name="gf-e2e"\nrun/main_scene="res://main.tscn"\n\n[editor_plugins]\nenabled=PackedStringArray("res://addons/godot_ai/plugin.cfg")\n'
      )
      writeFileSync(path.join(proj, 'main.tscn'), MAIN_TSCN)
      mkdirSync(path.join(proj, 'addons'), { recursive: true })
      mkdirSync(path.join(proj, 'addons', 'godot_ai'), { recursive: true })
      for (const entry of readdirRecursive(vendorPluginDir)) {
        const dest = path.join(proj, 'addons', 'godot_ai', entry.rel)
        mkdirSync(path.dirname(dest), { recursive: true })
        copyFileSync(entry.abs, dest)
      }
      applyPortEnvPatch(path.join(proj, 'addons', 'godot_ai'))
      mkdirSync(path.join(proj, '.anfogame'), { recursive: true })

      // 隔离端口（防与用户在跑的壳/网关冲突）；db 落临时项目
      process.env['ANFOGAME_ACTIVE_PROJECT_ID'] = 'gf-e2e'
      process.env['ANFOGAME_ACTIVE_PROJECT_PATH'] = proj
      process.env['ANFOGAME_GODOTAI_HTTP_PORT'] = '18010'
      process.env['ANFOGAME_GODOTAI_WS_PORT'] = '19510'
      process.env['ANFOGAME_LOG_LEVEL'] = 'debug'
      runtime = buildRuntime()
      // 插件发现 HTTP 面必须监听（M2 实测教训的坑：不监听会被插件 probe 误判 ws 端口被占）
      httpServer = serveGatewayHttp(runtime)
      const ctx = runtime.toolContext(null, 'http')

      const startRec = await runtime.registry.execute(ctx, 'editor_start', {})
      const startOk = startRec.ok
        ? startRec
        : // 全新 editor-data 隔离目录的首启可能超 60s 握手预算（上游插件 update barrier 首启流程；
          // 实测首跑挂、重跑暖目录即连）——失败即停旧实例重试一次
          await (async () => {
            await runtime.registry.execute(ctx, 'editor_stop', {})
            return runtime.registry.execute(ctx, 'editor_start', {})
          })()
      expect(startOk.ok, `editor_start 失败: ${startOk.errorMessage ?? ''}`).toBe(true)

      const openRec = await runtime.registry.execute(ctx, 'editor_call', { command: 'open_scene', params: { path: 'res://main.tscn' } })
      expect(openRec.ok, `open_scene 失败: ${openRec.errorMessage ?? ''}`).toBe(true)

      const gfRec = await runtime.registry.execute(ctx, 'game_frame', { maxResolution: 512 })
      if (!gfRec.ok) {
        // 失败诊断：完整 game_status + 游戏侧日志（不掩盖，直接可见）
        const st = await runtime.registry.execute(ctx, 'editor_call', { command: 'get_editor_state' })
        console.log('[e2e-diag] editor_state:', JSON.stringify(st.data).slice(0, 1500))
        const logs = await runtime.registry.execute(ctx, 'editor_call', { command: 'get_logs', params: { source: 'game' } })
        console.log('[e2e-diag] game logs:', JSON.stringify(logs.data).slice(0, 1000))
      }
      expect(gfRec.ok, `game_frame 失败: ${gfRec.errorCode ?? ''} ${gfRec.errorMessage ?? ''}`).toBe(true)
      const data = gfRec.data as { path: string; width: number; height: number; image: { data: string } | null; staleFrame: boolean }
      assertRealPng(path.join(proj, data.path), 200)
      expect(data.image?.data.length ?? 0).toBeGreaterThan(200)
    } finally {
      try {
        if (runtime !== null) {
          await runtime.registry.execute(runtime.toolContext(null, 'http'), 'editor_stop', {})
          runtime.close()
        }
        if (httpServer !== null) httpServer.stop(true)
      } catch {
        // 收敛失败不掩盖主断言（进程随测试退出；孤儿由 supervisor PID 树杀兜底）
      }
      // 清理 best-effort：Windows 句柄释放竞态（EBUSY）不应掩盖断言结果
      try {
        rmSync(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      } catch (e) {
        console.warn(`[game-frame.e2e] 临时目录清理失败（OS 兜底）: ${proj}`, e instanceof Error ? e.message : String(e))
      }
    }
  }, 600_000)
})

/** 目录递归枚举（相对路径 + 绝对路径对；插件注入用）。 */
function readdirRecursive(root: string): { rel: string; abs: string }[] {
  const out: { rel: string; abs: string }[] = []
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSyncPlain(dir)) {
      const abs = path.join(dir, name)
      const relNext = rel === '' ? name : `${rel}/${name}`
      if (statIsDir(abs)) walk(abs, relNext)
      else out.push({ rel: relNext, abs })
    }
  }
  walk(root, '')
  return out
}

function readdirSyncPlain(dir: string): string[] {
  return readdirSync(dir)
}

function statIsDir(p: string): boolean {
  return statSync(p).isDirectory()
}
