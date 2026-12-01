import { describe, expect, it, afterAll } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assertInside, assertNotInsideAny } from '../src/fs/jail'
import { serializeRecord, generateCapability, recordPath, capabilityDir } from '../src/godotai/capability'
import { TailBuffer } from '../src/godot/bin'
import { resolveTestScriptPath } from '../src/godot/test_runner'
import { ErrorCode, GatewayError, describeError } from '../src/errors'

describe('路径监禁（R7）', () => {
  const root = path.resolve('C:/tmp/root')

  it('根内路径放行并解析', () => {
    expect(assertInside(root, 'C:/tmp/root/sub/file.txt')).toBe(path.resolve('C:/tmp/root/sub/file.txt'))
    expect(assertInside(root, 'C:/tmp/root')).toBe(root)
  })

  it('越界与兄弟目录拒绝（含错误码断言）', () => {
    expect(() => assertInside(root, 'C:/tmp/root2/x')).toThrow(GatewayError)
    expect(() => assertInside(root, 'C:/tmp/root/../other')).toThrow(/路径越狱/)
    try {
      assertInside(root, 'C:/elsewhere')
      expect.unreachable()
    } catch (e) {
      expect(describeError(e).code).toBe(ErrorCode.PathEscaped)
    }
  })

  it('受保护区断言：根本身与根内均拒绝', () => {
    expect(() => assertNotInsideAny('C:/repo/vendor', ['C:/repo'])).toThrow(/受保护区/)
    expect(() => assertNotInsideAny('C:/repo', ['C:/repo'])).toThrow(/受保护区本身/)
    expect(() => assertNotInsideAny('C:/other', ['C:/repo'])).not.toThrow()
  })

  it('`..foo` 是合法子项不算越界（startsWith("..") 误伤回归）', () => {
    expect(assertInside(root, 'C:/tmp/root/..foo')).toBe(path.resolve('C:/tmp/root/..foo'))
  })
})

describe('路径监禁 realpath 规范化（junction/符号链接逃逸）', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  it('指向受保护区的 junction 不能写穿（Windows junction 免管理员）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jail-'))
    dirs.push(dir)
    const outside = path.join(dir, 'outside-target')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'x.txt'), 'x')
    const link = path.join(dir, 'link')
    symlinkSync(outside, link, 'junction')
    // 穿过 junction 的目标经 realpath 归一化后落在根外 → 拒绝
    expect(() => assertInside(path.join(dir, 'root'), path.join(link, 'escape.txt'))).toThrow(/路径越狱/)
    // 受保护区经 junction 别名访问同样拒绝
    expect(() => assertNotInsideAny(path.join(link, 'sub'), [outside])).toThrow(/受保护区/)
  })
})

describe('TailBuffer（有界尾部缓冲）', () => {
  it('保留尾部、丢弃头部、上限内不全量累计', () => {
    const buf = new TailBuffer(64)
    for (let i = 0; i < 100; i++) buf.append(Buffer.from(`L${String(i).padStart(3, '0')}\n`, 'utf8'))
    const text = buf.text()
    expect(text.length).toBeLessThanOrEqual(64)
    expect(text.endsWith('L099\n')).toBe(true)
    expect(text.startsWith('L000')).toBe(false)
  })
})

describe('test_run 测试脚本监禁（R7）', () => {
  const projectPath = path.resolve('C:/tmp/proj')

  it('拒绝非 res:// 路径（防项目外任意 GDScript 执行）', () => {
    expect(() => resolveTestScriptPath(projectPath, 'C:/evil.gd')).toThrow(/res:\/\//)
    expect(() => resolveTestScriptPath(projectPath, 'res://../evil.gd')).toThrow(/路径越狱/)
  })

  it('res:// 项目内路径放行并映射到项目目录', () => {
    expect(resolveTestScriptPath(projectPath, 'res://tests/test_runner.gd')).toBe(
      path.join(projectPath, 'tests', 'test_runner.gd')
    )
  })
})

describe('capability record', () => {
  it('生成形状：64/32 位小写 hex + http URL-safe 且互异', () => {
    const cap = generateCapability()
    expect(cap.version).toBe(1)
    expect(cap.websocket).toMatch(/^[0-9a-f]{64}$/)
    expect(cap.instance_nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(cap.http).toMatch(/^[A-Za-z0-9-_]{32,128}$/)
    expect(cap.http).not.toBe(cap.websocket)
  })

  it('序列化恰四键、≤1024B、纯 ASCII、无反斜杠', () => {
    const text = serializeRecord(generateCapability())
    const parsed = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(parsed).sort()).toEqual(['http', 'instance_nonce', 'version', 'websocket'])
    expect(text.length).toBeLessThanOrEqual(1024)
    expect(text).not.toContain('\\')
  })

  it('record 文件名编码 HTTP 端口；目录为 %LOCALAPPDATA% 固定路径', () => {
    expect(recordPath('C:/caps', 8000)).toBe(path.resolve('C:/caps/http-8000.json'))
    expect(capabilityDir('C:/Users/x/AppData/Local')).toBe(path.resolve('C:/Users/x/AppData/Local/godot-ai/capabilities'))
  })
})
