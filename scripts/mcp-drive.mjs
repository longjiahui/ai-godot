/**
 * MCP stdio 驱动辅助（M2 验收辅助，外部 agent 经聚合 MCP 驱动的最小客户端）。
 * 用法：bun scripts/mcp-drive.mjs <calls.json> [results.jsonl]
 * calls.json：[{ "name": "editor_start", "args": { "projectId": "..." }, "timeoutMs": 300000 }, ...]
 * （项目创建/登记已收敛到壳 /projects HTTP 面；MCP 面在壳注册的项目上迭代，projectId 缺省 = 全局选中项目）
 * 依序 initialize → notifications/initialized → 逐项 tools/call，结果以 JSONL 写出；
 * 单项失败不中断后续（结果内 ok=false），gateway stderr（日志）直通本进程 stderr。
 * 一次调用 = 一个 MCP 连接 = 一条审计 session；EOF 后 gateway 显式关停（含看护的编辑器）。
 */

import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const [callsFile, resultsFile] = process.argv.slice(2)
if (callsFile === undefined) {
  console.error('usage: bun scripts/mcp-drive.mjs <calls.json> [results.jsonl]')
  process.exit(2)
}
// PowerShell 5.1 的 utf8 落盘带 BOM，JSON.parse 拒绝——读取时剥离
const calls = JSON.parse(readFileSync(callsFile, 'utf-8').replace(/^\uFEFF/, ''))
if (!Array.isArray(calls)) throw new Error('calls.json 根必须是数组')
const gatewayDir = path.resolve(import.meta.dirname, '../apps/gateway')

const child = spawn('bun', ['run', 'src/mcp.ts'], { cwd: gatewayDir, stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''
const pending = new Map()
let nextId = 1
child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf-8')
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (line === '') continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      console.error(`[drive] 非 JSON stdout 行（截断）: ${line.slice(0, 200)}`)
      continue
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
})

function request(method, params, timeoutMs) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} 响应超时 (${String(timeoutMs)}ms)`))
    }, timeoutMs)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

const out = []
let hadThrow = false
try {
  const init = await request(
    'initialize',
    {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'anfogame-mcp-drive', version: '0.1.0' }
    },
    15_000
  )
  if (init.error !== undefined) throw new Error(`initialize 失败: ${JSON.stringify(init.error)}`)
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

  for (const call of calls) {
    const { name, args, timeoutMs = 180_000 } = call
    const t0 = Date.now()
    try {
      const res = await request('tools/call', { name, arguments: args ?? {} }, timeoutMs)
      const isError = res.result?.isError === true
      const text = res.result?.content?.[0]?.text ?? JSON.stringify(res)
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        payload = text
      }
      out.push({ call: name, ok: !isError, payload, durationMs: Date.now() - t0 })
      console.error(`[drive] ${name} -> ${isError ? 'ERROR' : 'ok'} (${String(Date.now() - t0)}ms)`)
    } catch (e) {
      hadThrow = true
      out.push({ call: name, ok: false, payload: { thrown: String(e) }, durationMs: Date.now() - t0 })
      console.error(`[drive] ${name} -> THROWN: ${String(e)}`)
    }
  }
} finally {
  // EOF：gateway 显式 shutdown（endSession + dispose 看护的编辑器），等待退出防僵尸
  child.stdin.end()
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.error('[drive] gateway 30s 内未退出，强杀')
      child.kill()
      resolve(-1)
    }, 30_000)
    child.on('exit', (c) => {
      clearTimeout(timer)
      resolve(c)
    })
  })
  console.error(`[drive] gateway exited (${String(code)})`)
}
const dest = resultsFile ?? path.join(path.dirname(path.resolve(callsFile)), 'results.jsonl')
writeFileSync(dest, out.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf-8')
console.log(dest)
process.exit(hadThrow ? 1 : 0)
