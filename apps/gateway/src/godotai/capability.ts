/**
 * godot-ai capability record：gateway（接管 Python server 角色）自生成密钥对并落盘，
 * 插件生命周期按「读 record → bearer 探活 → 版本/端口匹配」才授权连接。
 *
 * record 形状（插件侧校验极严，见 apps/gateway/docs/protocol.md §3.1）：
 * - 恰好 4 键：{version:1, http, websocket, instance_nonce}；≤1024 字节；纯 ASCII；不得含 `\`
 * - http：32–128 字符 URL-safe 令牌；websocket：64 位小写 hex；instance_nonce：32 位 hex；http != websocket
 * - Windows：目录固定 %LOCALAPPDATA%\godot-ai\capabilities\（env 覆盖被插件显式拒绝）
 * - 文件名 http-<http_port>.json（文件名编码 HTTP 端口，内容不含端口）
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { ErrorCode, GatewayError } from '../errors'

export interface CapabilityRecord {
  version: 1
  http: string
  websocket: string
  instance_nonce: string
}

const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function urlSafeToken(bytes: number, length: number): string {
  const buf = randomBytes(bytes)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += URL_SAFE[buf[i]! % URL_SAFE.length]
  }
  return out
}

export function generateCapability(): CapabilityRecord {
  const http = urlSafeToken(48, 48)
  const websocket = randomBytes(32).toString('hex') // 64 位小写 hex
  const instance_nonce = randomBytes(16).toString('hex') // 32 位 hex
  if (http === websocket) throw new GatewayError(ErrorCode.Internal, 'capability 生成冲突（http == websocket）')
  return { version: 1, http, websocket, instance_nonce }
}

/** Windows 固定路径（承上游：POSIX 才有 XDG/env 覆盖）。 */
export function capabilityDir(localAppData: string): string {
  return path.join(localAppData, 'godot-ai', 'capabilities')
}

export function recordPath(dir: string, httpPort: number): string {
  return path.join(dir, `http-${String(httpPort)}.json`)
}

/** 序列化并做插件侧同款严格自检（写前 fail-fast）。 */
export function serializeRecord(record: CapabilityRecord): string {
  const text = JSON.stringify({ version: record.version, http: record.http, websocket: record.websocket, instance_nonce: record.instance_nonce })
  const bytes = Buffer.byteLength(text, 'ascii')
  if (bytes > 1024) throw new GatewayError(ErrorCode.Internal, `capability record 超限（${String(bytes)} > 1024 字节）`)
  if (text.includes('\\')) throw new GatewayError(ErrorCode.Internal, 'capability record 含反斜杠（插件侧将拒绝）')
  for (const c of text) {
    const code = c.charCodeAt(0)
    if (code < 0x20 || code > 0x7e) throw new GatewayError(ErrorCode.Internal, 'capability record 含非 ASCII 可打印字符')
  }
  return text
}

export function writeCapabilityRecord(record: CapabilityRecord, dir: string, httpPort: number): string {
  mkdirSync(dir, { recursive: true })
  const file = recordPath(dir, httpPort)
  // 先写临时文件再同目录 rename 原子替换（承上游 capability.py:582-603）：插件在写入
  // 中途读取不会拿到半截 JSON（插件对空/坏 record 安全重试，但半截内容可能被误读）
  const tmp = `${file}.tmp`
  writeFileSync(tmp, serializeRecord(record), { encoding: 'ascii' })
  renameSync(tmp, file)
  return file
}
