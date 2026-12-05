/**
 * snapshot / game_frame 工具面测试（默认集，无 Godot 依赖）：
 * fake runner / fake supervisor.call 注入覆盖 schema 拒绝、jail 监禁、导入前置 fail-fast、
 * 结果与 image 载荷形状、parseSnapResult 收窄（trust boundary）、lift 双面投影（tools/image.ts）、
 * per-project 串行队列、game_frame 编排闭环（run→poll→capture→stop；失败路径必收敛）。
 * 真环境 E2E 在 snapshot.e2e.test.ts（ANFOGAME_SNAPSHOT_E2E=1 门控独立）。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDb, type GatewayDb } from '../src/db/client'
import { ErrorCode, GatewayError } from '../src/errors'
import { parseSnapResult, runSnapshot, viewerScriptPath, type SnapshotRunRequest } from '../src/godot/snapshot_runner'
import { ensureMetaArea } from '../src/fs/meta-area'
import type { GatewayConfig } from '../src/config'
import type { Runtime } from '../src/runtime'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerSnapshotTools, type SnapshotToolDeps } from '../src/tools/snapshot'
import { registerGameFrameTool, type GameFrameToolDeps, type SupervisorCall } from '../src/tools/gameframe'
import { extractImage, isCanonicalBase64, toChatToolParts, toMcpContentBlocks } from '../src/tools/image'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-snapshot-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[snapshot.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

function freshProject(): string {
  return mkdtempSync(path.join(dir, 'proj-'))
}

function makeCtx(projectPath: string): { ctx: ToolContext; db: GatewayDb } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  const cfg = { activeProjectPath: projectPath } as GatewayConfig
  return { ctx: { cfg, db, sessionId: null, source: 'http' as const, unauthenticated: false, activeProject: { id: 'p1', path: projectPath } }, db }
}

/** 1×1 PNG（canonical base64）与无效载荷样本。 */
const PNG_1PX_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function fakeRunner(overrides: {
  base64?: string
  width?: number
  height?: number
  fail?: () => never
} = {}): { deps: SnapshotToolDeps; calls: SnapshotRunRequest[] } {
  const calls: SnapshotRunRequest[] = []
  return {
    calls,
    deps: {
      runRunner: async (_cfg, req) => {
        calls.push(req)
        if (overrides.fail !== undefined) return overrides.fail()
        writeFileSync(req.outAbs, Buffer.from(PNG_1PX_B64, 'base64'))
        return { width: overrides.width ?? 32, height: overrides.height ?? 24, bytes: 70, durationMs: 5, base64: overrides.base64 ?? PNG_1PX_B64 }
      }
    }
  }
}

function makeRegistry(deps?: SnapshotToolDeps): ToolRegistry {
  const reg = new ToolRegistry()
  registerSnapshotTools(reg, deps)
  return reg
}

describe('snapshot schema 拒绝', () => {
  const cases: { label: string; name: string; args: Record<string, unknown> }[] = [
    { label: 'scenePath 缺失', name: 'snapshot_scene', args: {} },
    { label: '绝对路径', name: 'snapshot_scene', args: { scenePath: 'C:/evil/x.tscn' } },
    { label: '反斜杠', name: 'snapshot_scene', args: { scenePath: 'a\\b.tscn' } },
    { label: '扩展名非白名单', name: 'snapshot_scene', args: { scenePath: 'scenes/x.tsn' } },
    { label: '大写路径段', name: 'snapshot_scene', args: { scenePath: 'Scenes/x.tscn' } },
    { label: 'maxResolution 越界', name: 'snapshot_scene', args: { scenePath: 'a/x.tscn', maxResolution: 4096 } },
    { label: 'assetPath 扩展名非白名单', name: 'snapshot_asset', args: { assetPath: 'a/x.fbx' } },
    { label: 'includeImage 字符串', name: 'snapshot_asset', args: { assetPath: 'a/x.glb', includeImage: 'yes' } },
    { label: '未知字段', name: 'snapshot_scene', args: { scenePath: 'a/x.tscn', zoom: 2 } }
  ]
  it.each(cases)('$label → E_BAD_REQUEST', async ({ name, args }) => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry().execute(ctx, name, args)
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe('E_BAD_REQUEST')
    db.close()
  })
})

describe('snapshot jail 与文件预检', () => {
  it('scenePath `..` 越界 → E_PATH_ESCAPED', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry().execute(ctx, 'snapshot_scene', { scenePath: '../outside.tscn' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.PathEscaped)
    db.close()
  })

  it('assetPath 落保留目录 .anfogame → E_PATH_ESCAPED', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry().execute(ctx, 'snapshot_asset', { assetPath: '.anfogame/steal.glb' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.PathEscaped)
    db.close()
  })

  it('文件不存在 → E_BAD_REQUEST（快速失败，不进渲染）', async () => {
    const proj = freshProject()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry({ runRunner: async () => ({ width: 1, height: 1, bytes: 1, durationMs: 1, base64: PNG_1PX_B64 }) }).execute(
      ctx,
      'snapshot_scene',
      { scenePath: 'scenes/ghost.tscn' }
    )
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe('E_BAD_REQUEST')
    db.close()
  })

  it('asset 未导入（缺 .import）→ E_SNAPSHOT_NOT_IMPORTED', async () => {
    const proj = freshProject()
    mkdirSmoke(proj, 'assets/3d')
    writeFileSync(path.join(proj, 'assets', '3d', 'robot.glb'), 'x')
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry({ runRunner: async () => ({ width: 1, height: 1, bytes: 1, durationMs: 1, base64: PNG_1PX_B64 }) }).execute(
      ctx,
      'snapshot_asset',
      { assetPath: 'assets/3d/robot.glb' }
    )
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.SnapshotNotImported)
    expect(rec.errorMessage ?? '').toContain('scan_filesystem')
    db.close()
  })
})

describe('snapshot 成功路径（fake runner）', () => {
  it('includeImage 默认 true：image 载荷 + 项目相对路径 + outAbs 落 .anfogame/snapshots', async () => {
    const proj = freshProject()
    mkdirSmoke(proj, 'scenes')
    writeFileSync(path.join(proj, 'scenes', 'level.tscn'), 'x')
    const { calls, deps } = fakeRunner()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry(deps).execute(ctx, 'snapshot_scene', { scenePath: 'res://scenes/level.tscn' })
    expect(rec.ok).toBe(true)
    expect(calls).toHaveLength(1)
    const req = calls[0] as SnapshotRunRequest
    expect(req.kind).toBe('scene')
    expect(req.relPath).toBe('scenes/level.tscn') // res:// 前缀已剥
    expect(path.dirname(req.outAbs)).toBe(path.join(proj, '.anfogame', 'snapshots'))
    expect(req.maxResolution).toBe(768)
    const data = rec.data as { path: string; width: number; bytes: number; image: { data: string; mediaType: string } | null }
    expect(data.path).toMatch(/^\.anfogame\/snapshots\/level-\d+\.png$/)
    expect(data.width).toBe(32)
    expect(data.image?.mediaType).toBe('image/png')
    expect(isCanonicalBase64(data.image?.data ?? '')).toBe(true)
    db.close()
  })

  it('includeImage=false：image 为 null（仅回路径省预算）；maxResolution 自定义生效', async () => {
    const proj = freshProject()
    mkdirSmoke(proj, 'assets/3d')
    writeFileSync(path.join(proj, 'assets', '3d', 'Robot.glb'), 'x')
    writeFileSync(path.join(proj, 'assets', '3d', 'Robot.glb.import'), 'x')
    const { calls, deps } = fakeRunner()
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry(deps).execute(ctx, 'snapshot_asset', { assetPath: 'assets/3d/Robot.glb', maxResolution: 512, includeImage: false })
    expect(rec.ok).toBe(true)
    const req = calls[0] as SnapshotRunRequest
    expect(req.maxResolution).toBe(512)
    const data = rec.data as { image: unknown; path: string }
    expect(data.image).toBeNull()
    expect(data.path).toContain('robot-') // stem 折叠小写
    db.close()
  })

  it('runner 抛 E_SNAPSHOT_EMPTY → 信封错误码原样', async () => {
    const proj = freshProject()
    mkdirSmoke(proj, 'scenes')
    writeFileSync(path.join(proj, 'scenes', 'empty.tscn'), 'x')
    const { ctx, db } = makeCtx(proj)
    const rec = await makeRegistry({
      runRunner: () => {
        throw new GatewayError(ErrorCode.SnapshotEmpty, '无可渲染内容')
      }
    }).execute(ctx, 'snapshot_scene', { scenePath: 'scenes/empty.tscn' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.SnapshotEmpty)
    db.close()
  })
})

describe('parseSnapResult 收窄（trust boundary）', () => {
  const okTail = 'SNAP_RESULT:{"ok":true,"msg":"","w":800,"h":600,"out":"C:/x.png"}'
  it('合法尾部解析成功（容忍先行日志）', () => {
    expect(parseSnapResult('Godot v4.7.2 log\n' + okTail)).toEqual({ ok: true, msg: '', w: 800, h: 600 })
  })
  it('无标记 → null', () => {
    expect(parseSnapResult('no marker here')).toBeNull()
  })
  it('JSON 损坏 → null', () => {
    expect(parseSnapResult('SNAP_RESULT:{broken')).toBeNull()
  })
  it.each([
    { label: 'w 非整数', json: '{"ok":true,"msg":"","w":800.5,"h":600,"out":"x"}' },
    { label: 'ok 非布尔', json: '{"ok":"yes","msg":"","w":800,"h":600,"out":"x"}' },
    { label: '缺 msg', json: '{"ok":true,"w":800,"h":600,"out":"x"}' },
    { label: '根为数组', json: '[1,2]' }
  ])('$label → null', ({ json }) => {
    expect(parseSnapResult('SNAP_RESULT:' + json)).toBeNull()
  })
})

describe('lift 双面投影（tools/image.ts）', () => {
  const data = { path: 'a.png', width: 1, image: { data: PNG_1PX_B64, mediaType: 'image/png' } }

  it('canonical base64 判定矩阵', () => {
    expect(isCanonicalBase64(PNG_1PX_B64)).toBe(true)
    expect(isCanonicalBase64('a===')).toBe(false) // padding 过长
    expect(isCanonicalBase64('ab')).toBe(false) // 长度不对齐
    expect(isCanonicalBase64('a b!')).toBe(false) // 非法字符
  })

  it('extractImage：合法收窄 / 非法与缺失回 null（不抛）', () => {
    expect(extractImage(data)?.data).toBe(PNG_1PX_B64)
    expect(extractImage({ image: { data: 'x@x', mediaType: 'image/png' } })).toBeNull()
    expect(extractImage({ image: { data: PNG_1PX_B64, mediaType: 'image/jpeg' } })).toBeNull()
    expect(extractImage({})).toBeNull()
    expect(extractImage(null)).toBeNull()
    expect(extractImage('text')).toBeNull()
  })

  it('MCP face：有 image → text + image block（mimeType 命名；文本内载荷摘除）', () => {
    const blocks = toMcpContentBlocks(JSON.stringify({ c: 0, data }), data)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]?.type).toBe('text')
    expect(blocks[1]).toEqual({ type: 'image', data: PNG_1PX_B64, mimeType: 'image/png' })
    const textBlock = blocks[0] as { text: string }
    expect(textBlock.text).toContain('a.png')
    expect(textBlock.text).not.toContain(PNG_1PX_B64)
  })

  it('MCP face：无 image → 纯 text 单块（原信封）', () => {
    const plain = { c: 0, data: { path: 'a.png' } }
    const blocks = toMcpContentBlocks(JSON.stringify(plain), plain.data)
    expect(blocks).toHaveLength(1)
    expect((blocks[0] as { text: string }).text).toBe(JSON.stringify(plain))
  })

  it('chat face：Form A parts（字段名 data+mediaType；text 保持 {output:...} 形状且载荷摘除）', () => {
    const parts = toChatToolParts(data)
    expect(parts).not.toBeNull()
    expect(parts).toHaveLength(2)
    expect(parts?.[1]).toEqual({ type: 'image', data: PNG_1PX_B64, mediaType: 'image/png' })
    const text = JSON.parse((parts?.[0] as { text: string }).text) as { output: { image: { data: string } } }
    expect(text.output.image.data).not.toBe(PNG_1PX_B64)
  })

  it('chat face：无合法 image → null（调用方走原 output 路径）', () => {
    expect(toChatToolParts({ path: 'a.png' })).toBeNull()
    expect(toChatToolParts({ image: { data: 'bad@@', mediaType: 'image/png' } })).toBeNull()
  })
})

describe('per-project 串行队列', () => {
  it('同项目并发快照顺序执行不重叠；不同项目并行', async () => {
    const proj = freshProject()
    const events: string[] = []
    const fakeExec = async (_exe: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string; durationMs: number }> => {
      const tag = args[args.indexOf('--') + 1] + ':' + args[args.indexOf('--') + 2]
      events.push(`start:${tag}`)
      await new Promise((r) => setTimeout(r, 20))
      events.push(`end:${tag}`)
      const out = args[args.indexOf('--') + 3]
      if (out === undefined) throw new Error('fake exec: args 缺 out 段')
      writeFileSync(out, Buffer.from(PNG_1PX_B64, 'base64'))
      return { code: 0, stdout: `SNAP_RESULT:${JSON.stringify({ ok: true, msg: '', w: 32, h: 32, out })}`, stderr: '', durationMs: 20 }
    }
    const cfgA = { activeProjectPath: proj } as GatewayConfig
    const cfgB = { activeProjectPath: freshProject() } as GatewayConfig
    ensureMetaArea(proj, 'snapshots')
    ensureMetaArea(cfgB.activeProjectPath, 'snapshots')
    const req = (kind: string, p: string, out: string): SnapshotRunRequest => ({ kind: kind as 'scene', relPath: p, outAbs: out, maxResolution: 768 })
    writeFileSync(path.join(proj, 'a.png.b64'), '', 'utf-8')
    const [r1, r2, r3] = await Promise.all([
      runSnapshot(cfgA, req('scene', 'a.tscn', path.join(dir, `q${Math.random().toString(36).slice(2)}.png`)), { exec: fakeExec }),
      runSnapshot(cfgA, req('scene', 'a.tscn', path.join(dir, `q${Math.random().toString(36).slice(2)}.png`)), { exec: fakeExec }),
      runSnapshot(cfgB, req('asset', 'b.glb', path.join(dir, `q${Math.random().toString(36).slice(2)}.png`)), { exec: fakeExec })
    ])
    expect(r1.base64).toBe(PNG_1PX_B64)
    expect(r2.base64).toBe(PNG_1PX_B64)
    expect(r3.base64).toBe(PNG_1PX_B64)
    // 同项目 A 的两次：串行无重叠（严格 start→end→start→end 序；indexOf 对重复串恒命首条，须按序数定位）
    const aTagged = events.map((e, i) => ({ e, i })).filter((x) => x.e.includes('scene:a.tscn'))
    expect(aTagged.map((x) => x.e), JSON.stringify(events)).toEqual([
      'start:scene:a.tscn',
      'end:scene:a.tscn',
      'start:scene:a.tscn',
      'end:scene:a.tscn'
    ])
    // B 与 A 并行：B 的 start 早于 A 第二次 start（队列独立）
    const secondAStart = aTagged[2]?.i ?? -1
    expect(events.findIndex((e) => e.startsWith('start:asset')), JSON.stringify(events)).toBeLessThan(secondAStart)
  })
})

describe('viewer 资产存在性', () => {
  it('viewer.gd 随包分发', () => {
    expect(existsSync(viewerScriptPath())).toBe(true)
  })
})

/* ---------------- game_frame 编排 ---------------- */

interface CallRecord {
  command: string
  params: Record<string, unknown>
}

function fakeRuntime(running: boolean): Runtime {
  return {
    supervisor: {
      status: () => ({ running, projectId: 'p1', projectPath: '/x', pid: 1, session: { state: 'idle', sessionId: null, editorPid: null, pluginVersion: null, godotVersion: null, projectPath: null, readiness: null } }),
      call: async () => {
        throw new Error('fake runtime call 不应被直接调用（走 deps.call）')
      }
    }
  } as unknown as Runtime
}

function fakeCall(script: (command: string, n: number) => { data: unknown } | { error: unknown }, opts: { failStop?: boolean } = {}): {
  deps: Pick<GameFrameToolDeps, 'call' | 'sleep' | 'now'>
  calls: CallRecord[]
} {
  const calls: CallRecord[] = []
  let n = 0
  const call: SupervisorCall = async (command, params) => {
    calls.push({ command, params })
    if (command === 'stop_project' && opts.failStop === true) throw new GatewayError(ErrorCode.EditorDown, 'session down')
    const out = script(command, n)
    n++
    if ('error' in out) throw out.error as unknown
    return { data: (out as { data: unknown }).data, readiness: 'ready' }
  }
  const sleep = async (): Promise<void> => undefined // 测试内不真等待
  let tick = 0
  const now = (): number => {
    tick++
    return tick * 1000
  }
  return { deps: { call, sleep, now }, calls }
}

/** 上游真实形状：is_playing/game_capture_ready 顶层直挂；game_status 内是 active/ready 镜像。 */
const READY_STATE = { is_playing: true, game_capture_ready: true, game_status: { active: true, ready: true } }
const PLAYING_NOT_READY = { is_playing: true, game_capture_ready: false, game_status: { active: true, ready: false } }
const STOPPED_STATE = { is_playing: false, game_capture_ready: false, game_status: { active: false, ready: false } }
const CAPTURE = { image_base64: PNG_1PX_B64, width: 64, height: 48, format: 'png', stale_frame: false }

describe('game_frame 编排闭环', () => {
  it('成功：run → poll ready → capture → stop 顺序收敛，结果含 image 与路径', async () => {
    const proj = freshProject()
    const { deps, calls } = fakeCall((command) => {
      if (command === 'get_editor_state') return { data: READY_STATE }
      if (command === 'take_screenshot') return { data: CAPTURE }
      return { data: {} }
    })
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), deps)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(true)
    const data = rec.data as { path: string; width: number; image: { data: string } | null; staleFrame: boolean }
    expect(data.width).toBe(64)
    expect(data.image?.data).toBe(PNG_1PX_B64)
    expect(data.staleFrame).toBe(false)
    expect(data.path).toMatch(/^\.anfogame\/snapshots\/gameframe-\d+\.png$/)
    expect(existsSync(path.join(proj, data.path))).toBe(true)
    const order = calls.map((c) => c.command)
    expect(order).toEqual(['run_project', 'get_editor_state', 'take_screenshot', 'stop_project'])
    expect(calls.find((c) => c.command === 'run_project')?.params).toEqual({ mode: 'current', autosave: false })
    expect(calls.find((c) => c.command === 'take_screenshot')?.params).toEqual({ source: 'game', max_resolution: 768 })
    db.close()
  })

  it('编辑器未运行 → E_GAMEFRAME_RUN_FAILED（引导 editor_start）', async () => {
    const proj = freshProject()
    const { deps, calls } = fakeCall(() => ({ data: {} }))
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(false), deps)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.GameFrameRunFailed)
    expect(rec.errorMessage ?? '').toContain('editor_start')
    expect(calls).toHaveLength(0)
    db.close()
  })

  it('capture 无有效图像 → E_GAMEFRAME_CAPTURE_EMPTY 且 stop 仍收敛', async () => {
    const proj = freshProject()
    const { deps, calls } = fakeCall((command) => {
      if (command === 'get_editor_state') return { data: READY_STATE }
      if (command === 'take_screenshot') return { data: { image_base64: 'not@@valid', width: 1, height: 1 } }
      return { data: {} }
    })
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), deps)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.GameFrameCaptureEmpty)
    expect(calls.map((c) => c.command)).toContain('stop_project')
    db.close()
  })

  it('capture 抛错 → stop 仍收敛且错误带 stop 失败注记', async () => {
    const proj = freshProject()
    const { deps } = fakeCall(
      (command) => {
        if (command === 'get_editor_state') return { data: READY_STATE }
        if (command === 'take_screenshot') return { data: CAPTURE }
        return { data: {} }
      },
      { failStop: true }
    )
    // capture 失败路径：take_screenshot 抛
    const depsFail: GameFrameToolDeps = {
      ...deps,
      call: async (command, params) => {
        if (command === 'take_screenshot') throw new GatewayError(ErrorCode.EditorDown, 'editor died mid-capture')
        return deps.call!(command, params)
      }
    }
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), depsFail)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.EditorDown)
    expect(rec.errorMessage ?? '').toContain('stop_project 失败')
    db.close()
  })

  it('就绪超时 → E_GAMEFRAME_NOT_READY（now 注入快速到期）+ stop 收敛', async () => {
    const proj = freshProject()
    const { deps, calls } = fakeCall((command) => {
      if (command === 'get_editor_state') return { data: PLAYING_NOT_READY }
      return { data: {} }
    })
    let t = 0
    const depsFast: GameFrameToolDeps = { ...deps, now: () => (t += 31_000 / 3) }
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), depsFast)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.GameFrameNotReady)
    expect(calls.map((c) => c.command)).toContain('stop_project')
    db.close()
  })

  it('游戏提前退出（is_playing 翻 false）→ E_GAMEFRAME_NOT_READY + stop 收敛', async () => {
    const proj = freshProject()
    let n = 0
    const { deps, calls } = fakeCall((command) => {
      if (command === 'get_editor_state') {
        n++
        return n === 1 ? { data: PLAYING_NOT_READY } : { data: STOPPED_STATE }
      }
      return { data: {} }
    })
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), deps)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.GameFrameNotReady)
    expect(rec.errorMessage ?? '').toContain('提前退出')
    expect(calls.map((c) => c.command)).toContain('stop_project')
    db.close()
  })

  it('回归：仅 game_status 镜像字段（无顶层 is_playing/capture_ready）也判定就绪', async () => {
    const proj = freshProject()
    const { deps } = fakeCall((command) => {
      if (command === 'get_editor_state') return { data: { game_status: { active: true, ready: true } } }
      if (command === 'take_screenshot') return { data: CAPTURE }
      return { data: {} }
    })
    const reg = new ToolRegistry()
    registerGameFrameTool(reg, fakeRuntime(true), deps)
    const { ctx, db } = makeCtx(proj)
    const rec = await reg.execute(ctx, 'game_frame', {})
    expect(rec.ok).toBe(true)
    db.close()
  })
})

/** 测试辅小：确保子目录存在（约定别名，避免每处 mkdirSync 噪音）。 */
function mkdirSmoke(root: string, rel: string): void {
  mkdirSync(path.join(root, rel), { recursive: true })
}
