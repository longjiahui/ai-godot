import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  assertFiniteParams,
  expectedClientProof,
  HandshakeReject,
  newNonce,
  parseAuthHello,
  parseAuthResponse,
  serverProof,
  strictJsonParse
} from '../src/godotai/handshake'

/** 构造与上游一致的转录缓冲（域串 + \n<UTF-8字节数>:<值>，int 十进制）。 */
function refMessage(domain: string, values: Array<string | number>): Buffer {
  let msg = Buffer.from(domain, 'utf8')
  for (const v of values) {
    const enc = Buffer.from(typeof v === 'number' ? String(v) : v, 'utf8')
    msg = Buffer.concat([msg, Buffer.from(`\n${String(enc.length)}:`, 'ascii'), enc])
  }
  return msg
}

/** 用同算法独立复算（锁定转录格式）。 */
function refProof(keyHex: string, domain: string, values: Array<string | number>): string {
  return createHmac('sha256', Buffer.from(keyHex, 'ascii')).update(refMessage(domain, values)).digest('hex')
}

describe('serverProof 转录格式', () => {
  it('与独立复算一致（含 UTF-8 字节数前缀与 int 十进制化）', () => {
    const key = 'a'.repeat(64)
    const got = serverProof(key, 'c'.repeat(64), 'd'.repeat(64), '4.4.2')
    expect(got).toBe(refProof(key, 'godot-ai-ws-v2/server-proof', [2, 'c'.repeat(64), 'd'.repeat(64), '4.4.2']))
  })

  it('多字节值按 UTF-8 字节数计前缀', () => {
    const key = 'f'.repeat(64)
    const path = 'C:/项目/路径' // 多字节，字符数 != 字节数
    const got = expectedClientProof(key, 'c'.repeat(64), 'd'.repeat(64), '4.4.2', 'godot-ai@abc', '4.7-stable', path, '4.4.2', 'ready', 123, 'managed')
    expect(got).toBe(
      refProof(key, 'godot-ai-ws-v2/client-proof', [
        2,
        'c'.repeat(64),
        'd'.repeat(64),
        '4.4.2',
        'godot-ai@abc',
        '4.7-stable',
        path,
        '4.4.2',
        'ready',
        123,
        'managed'
      ])
    )
  })

  it('key 为 hex 字符串 ASCII 字节而非解码字节', () => {
    // 同一 key 的两种解释（64 字符 ASCII vs hex 解码后的 32 字节）必须产出不同 proof，
    // 直接锁定 key 编码语义（上游 websocket.py:112 用 hex 字符串的 ASCII 字节）
    const key = 'a'.repeat(64)
    const values: Array<string | number> = [2, 'c'.repeat(64), 'd'.repeat(64), '4.4.2']
    const asAscii = serverProof(key, 'c'.repeat(64), 'd'.repeat(64), '4.4.2')
    const asDecoded = createHmac('sha256', Buffer.from(key, 'hex'))
      .update(refMessage('godot-ai-ws-v2/server-proof', values))
      .digest('hex')
    expect(asAscii).not.toBe(asDecoded)
  })
})

describe('strictJsonParse', () => {
  it('拒绝重复键（顶层与嵌套）', () => {
    expect(() => strictJsonParse('{"a":1,"a":2}')).toThrow(/重复 JSON 键/)
    expect(() => strictJsonParse('{"n":{"x":1,"x":2}}')).toThrow(/重复 JSON 键/)
    expect(strictJsonParse('{"a":{"b":1}}')).toEqual({ a: { b: 1 } })
  })
})

describe('assertFiniteParams', () => {
  it('拒绝 NaN/Infinity（JS stringify 会静默变 null 的坑）', () => {
    expect(() => assertFiniteParams({ x: Number.NaN })).toThrow(/非有限数/)
    expect(() => assertFiniteParams({ x: { y: [1, Number.POSITIVE_INFINITY] } })).toThrow(/非有限数/)
    expect(() => assertFiniteParams({ x: 1, s: 'nan', n: null })).not.toThrow()
  })
})

describe('握手帧形状守卫', () => {
  it('auth_hello 键集精确 + nonce 形状 + close code 分流', () => {
    const nonce = newNonce()
    const hello = { type: 'auth_hello', protocol_version: 2, client_nonce: nonce }
    expect(parseAuthHello(hello).client_nonce).toBe(nonce)
    // 键集/字段域 → 1008；协议版本/帧阶段 → 4002（对齐上游 _HandshakeFailure 分流）
    expect(() => parseAuthHello({ ...hello, extra: 1 })).toThrow(HandshakeReject)
    try {
      parseAuthHello({ ...hello, extra: 1 })
      expect.unreachable()
    } catch (e) {
      expect((e as HandshakeReject).closeCode).toBe(1008)
    }
    try {
      parseAuthHello({ ...hello, protocol_version: 1 })
      expect.unreachable()
    } catch (e) {
      expect((e as HandshakeReject).closeCode).toBe(4002)
    }
    try {
      parseAuthHello({ type: 'auth_hello', protocol_version: 2, client_nonce: 'zz' })
      expect.unreachable()
    } catch (e) {
      expect((e as HandshakeReject).closeCode).toBe(1008)
      expect((e as Error).message).toMatch(/nonce 非法/)
    }
  })

  it('auth_response 12 键 + 字段域校验 + session_id 1-128（上游 envelope.py:15）', () => {
    const base = {
      type: 'auth_response',
      protocol_version: 2,
      client_nonce: newNonce(),
      server_nonce: newNonce(),
      client_proof: 'e'.repeat(64),
      session_id: 'godot-ai@7f9c3a10d8e426b1',
      godot_version: '4.7-stable (official)',
      project_path: 'C:/x/y',
      plugin_version: '4.4.2',
      readiness: 'ready',
      editor_pid: 123,
      server_launch_mode: 'managed'
    }
    expect(parseAuthResponse(base).session_id).toBe(base.session_id)
    // 长项目目录名的 slug 化 session_id（>64 ≤128）上游合法，gateway 必须放行
    const longSessionId = `${'p'.repeat(111)}@7f9c3a10d8e426b1`
    expect(longSessionId.length).toBe(128)
    expect(parseAuthResponse({ ...base, session_id: longSessionId }).session_id).toBe(longSessionId)
    expect(() => parseAuthResponse({ ...base, session_id: 'x'.repeat(129) })).toThrow(/session_id 非法/)
    expect(() => parseAuthResponse({ ...base, session_id: '带空格 id' })).toThrow(/session_id 非法/)
    const extra = { ...base, extra: 1 }
    expect(() => parseAuthResponse(extra)).toThrow(/键集不精确/)
    expect(() => parseAuthResponse({ ...base, editor_pid: -1 })).toThrow(/editor_pid/)
    // 上游 editor_pid ge=0（envelope.py:118）：0 合法
    expect(parseAuthResponse({ ...base, editor_pid: 0 }).editor_pid).toBe(0)
    expect(() => parseAuthResponse({ ...base, client_proof: 'short' })).toThrow(/client_proof/)
    // server_launch_mode 字符集（envelope.py:119-122）
    expect(() => parseAuthResponse({ ...base, server_launch_mode: 'bad mode!' })).toThrow(/server_launch_mode/)
    expect(parseAuthResponse({ ...base, server_launch_mode: 'editor+attach.v1' }).server_launch_mode).toBe('editor+attach.v1')
  })
})
