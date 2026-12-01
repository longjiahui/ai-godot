import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { assertInside, assertNotInsideAny } from '../src/fs/jail'
import { serializeRecord, generateCapability, recordPath, capabilityDir } from '../src/godotai/capability'
import { ErrorCode, GatewayError, describeError } from '../src/errors'

describe('路径监禁（R7）', () => {
  const root = path.resolve('C:/tmp/root')

  it('根内路径放行并解析', () => {
    expect(assertInside(root, 'C:/tmp/root/sub/file.txt')).toBe(path.resolve('C:/tmp/root/sub/file.txt'))
    expect(assertInside(root, 'C:/tmp/root')).toBe(root)
  })

  it('越界与兄弟目录拒绝', () => {
    expect(() => assertInside(root, 'C:/tmp/root2/x')).toThrow(GatewayError)
    expect(() => assertInside(root, 'C:/tmp/root/../other')).toThrow(/路径越狱/)
    try {
      assertInside(root, 'C:/elsewhere')
    } catch (e) {
      expect(describeError(e).code).toBe(ErrorCode.PathEscaped)
    }
  })

  it('受保护区断言：根本身与根内均拒绝', () => {
    expect(() => assertNotInsideAny('C:/repo/vendor', ['C:/repo'])).toThrow(/受保护区/)
    expect(() => assertNotInsideAny('C:/repo', ['C:/repo'])).toThrow(/受保护区本身/)
    expect(() => assertNotInsideAny('C:/other', ['C:/repo'])).not.toThrow()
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
