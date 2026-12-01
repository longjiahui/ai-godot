import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  assertFiniteParams,
  expectedClientProof,
  newNonce,
  parseAuthHello,
  parseAuthResponse,
  serverProof,
  strictJsonParse
} from '../src/godotai/handshake'

/** 用同算法独立复算（锁定转录格式：域串 + \n<UTF-8字节数>:<值>，int 十进制）。 */
function refProof(keyHex: string, domain: string, values: Array<string | number>): string {
  let msg = Buffer.from(domain, 'utf8')
  for (const v of values) {
    const enc = Buffer.from(typeof v === 'number' ? String(v) : v, 'utf8')
    msg = Buffer.concat([msg, Buffer.from(`\n${String(enc.length)}:`, 'ascii'), enc])
  }
  return createHmac('sha256', Buffer.from(keyHex, 'ascii')).update(msg).digest('hex')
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

  it('key 为 hex 字符串 ASCII 字节而非解码字节（不同 key 产出不同 proof）', () => {
    const p1 = serverProof('a'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), '4.4.2')
    const p2 = serverProof('b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), '4.4.2')
    expect(p1).not.toBe(p2)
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
  it('auth_hello 键集精确 + nonce 形状', () => {
    const nonce = newNonce()
    expect(parseAuthHello(JSON.stringify({ type: 'auth_hello', protocol_version: 2, client_nonce: nonce })).client_nonce).toBe(nonce)
    expect(() => parseAuthHello(JSON.stringify({ type: 'auth_hello', protocol_version: 2, client_nonce: nonce, extra: 1 }))).toThrow(/键集不精确/)
    expect(() => parseAuthHello(JSON.stringify({ type: 'auth_hello', protocol_version: 2, client_nonce: 'zz' }))).toThrow(/nonce 非法/)
    expect(() => parseAuthHello(JSON.stringify({ type: 'auth_hello', protocol_version: 1, client_nonce: nonce }))).toThrow(/协议版本/)
  })

  it('auth_response 12 键 + 字段域校验', () => {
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
    expect(parseAuthResponse(JSON.stringify(base)).session_id).toBe(base.session_id)
    const extra = { ...base, extra: 1 }
    expect(() => parseAuthResponse(JSON.stringify(extra))).toThrow(/键集不精确/)
    expect(() => parseAuthResponse(JSON.stringify({ ...base, editor_pid: -1 }))).toThrow(/editor_pid/)
    expect(() => parseAuthResponse(JSON.stringify({ ...base, client_proof: 'short' }))).toThrow(/client_proof/)
  })
})
