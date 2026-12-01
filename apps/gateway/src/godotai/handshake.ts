/**
 * v4 protocol 2 四步握手：HMAC proof 计算/校验与严格帧处理。
 * 算法与上游逐字节一致（vendor/godot-ai/src/godot_ai/transport/websocket.py:83-115 ↔
 * plugin/addons/godot_ai/connection.gd:819-836）；规格见 apps/gateway/docs/protocol.md §3。
 *
 * 关键坑（§10）：
 * - HMAC key = 64 hex 字符串的 ASCII 字节（不是解码后的 32 字节）
 * - 转录长度前缀 = UTF-8 字节数的 ASCII 十进制，格式 \n<len>:<value>；int → 十进制字符串
 * - project_path 按原串参与（不得规范化）；全部小写 hex
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const PROTOCOL_VERSION = 2
export const SERVER_VERSION = '4.4.2' // 必须与所配套 vendored 插件版本字符串精确相等（§5 版本门）

const DOMAIN_SERVER_PROOF = 'godot-ai-ws-v2/server-proof'
const DOMAIN_CLIENT_PROOF = 'godot-ai-ws-v2/client-proof'

/** 64 位小写 hex nonce。 */
export function newNonce(): string {
  return randomBytes(32).toString('hex')
}

function proofMessage(domain: string, values: ReadonlyArray<string | number>): Buffer {
  const parts: Buffer[] = [Buffer.from(domain, 'utf8')]
  for (const value of values) {
    const encoded = Buffer.from(typeof value === 'number' ? String(value) : value, 'utf8')
    parts.push(Buffer.from(`\n${String(encoded.length)}:`, 'ascii'), encoded)
  }
  return Buffer.concat(parts)
}

function hmacProof(keyHex: string, domain: string, values: ReadonlyArray<string | number>): string {
  return createHmac('sha256', Buffer.from(keyHex, 'ascii')).update(proofMessage(domain, values)).digest('hex')
}

/** server proof：values = (protocol_version, client_nonce, server_nonce, server_version)。 */
export function serverProof(
  keyHex: string,
  clientNonce: string,
  serverNonce: string,
  serverVersion: string
): string {
  return hmacProof(keyHex, DOMAIN_SERVER_PROOF, [PROTOCOL_VERSION, clientNonce, serverNonce, serverVersion])
}

/** client proof 重算（校验插件 auth_response 用），values 顺序固定（11 项）。 */
export function expectedClientProof(
  keyHex: string,
  clientNonce: string,
  serverNonce: string,
  serverVersion: string,
  sessionId: string,
  godotVersion: string,
  projectPath: string,
  pluginVersion: string,
  readiness: string,
  editorPid: number,
  serverLaunchMode: string
): string {
  return hmacProof(keyHex, DOMAIN_CLIENT_PROOF, [
    PROTOCOL_VERSION,
    clientNonce,
    serverNonce,
    serverVersion,
    sessionId,
    godotVersion,
    projectPath,
    pluginVersion,
    readiness,
    editorPid,
    serverLaunchMode
  ])
}

/** 常数时间比较（长度不齐直接 false，不泄露差异位）。 */
export function proofEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'ascii'), Buffer.from(b, 'ascii'))
  } catch {
    return false
  }
}

/**
 * 严格 JSON 解析（入站帧）：手写解析器，拒绝重复键与非有限常量（NaN/Infinity 字面量）。
 * 背景：JS JSON.parse 对重复键静默取后者（协议两侧 fail-closed）；Bun 下 reviver 的
 * this 绑定不可靠，故独立实现（协议帧 ≤4MiB，性能足够）。
 */
export function strictJsonParse(text: string): unknown {
  let i = 0
  const len = text.length

  const skipWs = (): void => {
    while (i < len) {
      const c = text[i]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++
      else break
    }
  }

  function fail(why: string): never {
    throw new Error(`非法 JSON: ${why}（位置 ${String(i)}）`)
  }

  function parseString(): string {
    i++ // 开引号
    const start = i
    while (i < len) {
      const code = text.charCodeAt(i)
      if (code === 0x22) {
        const s = text.slice(start, i)
        i++
        return s
      }
      if (code === 0x5c) return parseStringEscaped(start)
      if (code < 0x20) fail('字符串含控制字符')
      i++
    }
    fail('字符串未闭合')
  }

  function parseStringEscaped(start: number): string {
    let out = text.slice(start, i)
    while (i < len) {
      const ch = text[i]
      if (ch === '"') {
        i++
        return out
      }
      if (ch === '\\') {
        const next = text[i + 1]
        i += 2
        switch (next) {
          case '"': out += '"'; continue
          case '\\': out += '\\'; continue
          case '/': out += '/'; continue
          case 'b': out += '\b'; continue
          case 'f': out += '\f'; continue
          case 'n': out += '\n'; continue
          case 'r': out += '\r'; continue
          case 't': out += '\t'; continue
          case 'u': {
            const hex = text.slice(i, i + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('非法 \\u 转义')
            out += String.fromCharCode(parseInt(hex, 16))
            i += 4
            continue
          }
          default:
            fail(`非法转义 \\${String(next)}`)
        }
      }
      out += ch
      i++
    }
    fail('字符串未闭合')
  }

  const NUM_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y

  function parseNumber(): number {
    NUM_RE.lastIndex = i
    const m = NUM_RE.exec(text)
    if (m === null) fail('非法 token')
    i = NUM_RE.lastIndex
    return Number(m[0])
  }

  function parseValue(): unknown {
    skipWs()
    const c = text[i]
    if (c === '{') return parseObject()
    if (c === '[') return parseArray()
    if (c === '"') return parseString()
    if (text.startsWith('true', i)) { i += 4; return true }
    if (text.startsWith('false', i)) { i += 5; return false }
    if (text.startsWith('null', i)) { i += 4; return null }
    if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) return parseNumber()
    fail(`意外 token ${String(c)}`)
  }

  function parseArray(): unknown[] {
    i++ // [
    const arr: unknown[] = []
    skipWs()
    if (text[i] === ']') { i++; return arr }
    for (;;) {
      arr.push(parseValue())
      skipWs()
      if (text[i] === ',') { i++; continue }
      if (text[i] === ']') { i++; return arr }
      fail('数组期望 , 或 ]')
    }
  }

  function parseObject(): Record<string, unknown> {
    i++ // {
    const obj: Record<string, unknown> = {}
    const keys = new Set<string>()
    skipWs()
    if (text[i] === '}') { i++; return obj }
    for (;;) {
      skipWs()
      if (text[i] !== '"') fail('对象键必须是字符串')
      const key = parseString()
      if (keys.has(key)) throw new Error(`重复 JSON 键: ${key}`)
      keys.add(key)
      skipWs()
      if (text[i] !== ':') fail('对象期望冒号')
      i++
      obj[key] = parseValue()
      skipWs()
      if (text[i] === ',') { i++; continue }
      if (text[i] === '}') { i++; return obj }
      fail('对象期望 , 或 }')
    }
  }

  const value = parseValue()
  skipWs()
  if (i !== len) fail('末尾多余内容')
  return value
}

/** 出站参数校验：拒绝非有限数（JS JSON.stringify 会把 NaN/Infinity 静默变 null，协议 fail-closed）。 */
export function assertFiniteParams(value: unknown, path = 'params'): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} 含非有限数`)
    return
  }
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertFiniteParams(v, `${path}[${String(i)}]`))
    return
  }
  for (const [k, v] of Object.entries(value)) assertFiniteParams(v, `${path}.${k}`)
}

// ---- 握手帧形状守卫（键集精确匹配，多一键即 fail-closed）----

export interface AuthHello {
  type: 'auth_hello'
  protocol_version: number
  client_nonce: string
}

export interface AuthResponse {
  type: 'auth_response'
  protocol_version: number
  client_nonce: string
  server_nonce: string
  client_proof: string
  session_id: string
  godot_version: string
  project_path: string
  plugin_version: string
  readiness: string
  editor_pid: number
  server_launch_mode: string
}

const HELLO_KEYS = new Set(['type', 'protocol_version', 'client_nonce'])
const RESPONSE_KEYS = new Set([
  'type',
  'protocol_version',
  'client_nonce',
  'server_nonce',
  'client_proof',
  'session_id',
  'godot_version',
  'project_path',
  'plugin_version',
  'readiness',
  'editor_pid',
  'server_launch_mode'
])

function hasExactKeys(obj: object, keys: ReadonlySet<string>): boolean {
  const actual = new Set(Object.keys(obj))
  if (actual.size !== keys.size) return false
  for (const k of actual) {
    if (!keys.has(k)) return false
  }
  return true
}

const HEX64_RE = /^[0-9a-f]{64}$/

export function parseAuthHello(text: string): AuthHello {
  const obj = strictJsonParse(text) as Record<string, unknown> | null
  if (obj === null || typeof obj !== 'object' || !hasExactKeys(obj, HELLO_KEYS)) {
    throw new Error('auth_hello 键集不精确')
  }
  if (obj['type'] !== 'auth_hello') throw new Error('auth_hello type 不符')
  if (obj['protocol_version'] !== PROTOCOL_VERSION) throw new Error('协议版本不是 2')
  const nonce = obj['client_nonce']
  if (typeof nonce !== 'string' || !HEX64_RE.test(nonce)) throw new Error('client_nonce 非法')
  return obj as unknown as AuthHello
}

const READINESS_VALUES = new Set(['ready', 'importing', 'playing', 'no_scene'])

export function parseAuthResponse(text: string): AuthResponse {
  const obj = strictJsonParse(text) as Record<string, unknown> | null
  if (obj === null || typeof obj !== 'object' || !hasExactKeys(obj, RESPONSE_KEYS)) {
    throw new Error('auth_response 键集不精确')
  }
  const r = obj as unknown as AuthResponse
  if (r.type !== 'auth_response') throw new Error('auth_response type 不符')
  if (r.protocol_version !== PROTOCOL_VERSION) throw new Error('协议版本不是 2')
  if (!HEX64_RE.test(r.client_nonce) || !HEX64_RE.test(r.server_nonce)) throw new Error('nonce 非法')
  if (typeof r.client_proof !== 'string' || !/^[0-9a-f]{64}$/.test(r.client_proof)) throw new Error('client_proof 非法')
  // 上游 envelope.py:113-119：session_id/版本 token 1-64；project_path 1-4096；readiness 枚举
  for (const k of ['session_id', 'godot_version', 'plugin_version', 'server_launch_mode'] as const) {
    const v = r[k]
    if (typeof v !== 'string' || v.length === 0 || v.length > 64) throw new Error(`${k} 非法（须 1-64 字符）`)
  }
  if (typeof r.project_path !== 'string' || r.project_path.length === 0 || r.project_path.length > 4096) {
    throw new Error('project_path 非法（须 1-4096 字符）')
  }
  if (typeof r.readiness !== 'string' || !READINESS_VALUES.has(r.readiness)) throw new Error('readiness 非枚举值')
  if (!Number.isInteger(r.editor_pid) || r.editor_pid <= 0) throw new Error('editor_pid 非法')
  return r
}
