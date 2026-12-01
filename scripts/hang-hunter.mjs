/**
 * 挂死猎手（零 LLM 费用）：AUTO_EMBED=1 启动壳 + CDP 心跳采样，观测主进程何时失联。
 * 心跳超时 → 抓 electron 全部进程 Responding/线程等待快照 → 同步树杀 → 退出码 1。
 * 运行：node scripts/hang-hunter.mjs（先 pnpm --filter @anfogame/shell build）
 */

import { spawn, spawnSync } from 'node:child_process'
import { openSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const shellDir = fileURLToPath(new URL('../apps/shell/', import.meta.url))
const repoDir = fileURLToPath(new URL('../', import.meta.url))
const logPath = join(repoDir, 'scripts', '.hang-hunter-main.log')

async function pickCdpPort() {
  for (let i = 0; i < 10; i++) {
    const port = 9000 + Math.floor(Math.random() * 1000)
    try {
      await fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal: AbortSignal.timeout(500) })
    } catch {
      return port
    }
  }
  throw new Error('无空闲 CDP 端口')
}

const CDP_PORT = await pickCdpPort()
const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`
const WATCH_MS = 300_000

let ws = null
let msgId = 0
const pending = new Map()
console.log(`=== 挂死猎手（观测 ${String(WATCH_MS / 1000)}s，零 LLM） ===`)
const logFd = openSync(logPath, 'w')

function killTree() {
  if (electron !== null && electron.pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(electron.pid), '/T', '/F'], { stdio: 'ignore', shell: true })
  }
  try {
    ws?.close()
  } catch {
    /* noop */
  }
}

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function heartbeat(timeoutMs = 5000) {
  return Promise.race([
    cdp('Runtime.evaluate', { expression: '1+1', returnByValue: true }).then((r) => r.result?.value),
    sleep(timeoutMs).then(() => {
      throw new Error('heartbeat timeout')
    })
  ])
}

function snapshotProcesses() {
  // 原生 tasklist（不经 pwsh——spawnSync pwsh 在此环境观测到过假空结果）
  const out = spawnSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf-8', timeout: 10_000 })
  const outGodot = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Godot_v4.7.2-stable_win64.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf-8', timeout: 10_000 })
  const outBun = spawnSync('tasklist', ['/FI', 'IMAGENAME eq bun.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf-8', timeout: 10_000 })
  const fmt = (name, s) => {
    const text = String(s.stdout ?? '').trim()
    return `${name}: ${text === '' || text.startsWith('信息:') || text.startsWith('INFO:') ? '无' : text.split('\n').length + ' 个'}`
  }
  const self = electron === null ? 'n/a' : `exitCode=${String(electron.exitCode)} signal=${String(electron.signalCode)} killed=${String(electron.killed)}`
  return [fmt('electron', out), fmt('godot', outGodot), fmt('bun', outBun), `child{${self}}`].join(' | ')
}

const electron = spawn('npx electron .', {
  cwd: shellDir,
  env: { ...process.env, ANFOGAME_CDP_PORT: String(CDP_PORT) },
  stdio: ['ignore', logFd, logFd],
  shell: true
})
console.log(`electron(cmd) pid: ${String(electron.pid)}（main 日志 → ${logPath}）`)
electron.on('exit', (code, signal) => {
  console.error(`[electron exit] code=${String(code)} signal=${String(signal)} @ +${String(Math.round((Date.now() - startAt) / 1000))}s`)
})
const startAt = Date.now()

// 等 CDP 就绪
let page = null
const deadline = Date.now() + 40_000
while (Date.now() < deadline && page === null) {
  try {
    const res = await fetch(`${CDP_HTTP}/json/list`)
    const targets = (await res.json()).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl !== undefined)
    page = targets.find((t) => t.url.includes('index.html')) ?? targets[0]
  } catch {
    /* retry */
  }
  if (page === null) await sleep(300)
}
if (page === null) {
  console.error('[FAIL] CDP 未就绪')
  killTree()
  process.exit(1)
}
ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
ws.onmessage = (m) => {
  const data = JSON.parse(String(m.data))
  if (data.id !== undefined && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id)
    pending.delete(data.id)
    if (data.error !== undefined) reject(new Error(data.error.message))
    else resolve(data.result)
  }
}
ws.onclose = (e) => {
  console.error(`[ws close] code=${String(e.code ?? '')} @ +${String(Math.round((Date.now() - startAt) / 1000))}s（page 目标销毁/进程退出/DevTools 断开）`)
}
console.log('CDP 已连接，开始心跳观测')

const start = Date.now()
let beats = 0
try {
  for (;;) {
    const t = Math.round((Date.now() - start) / 1000)
    if (t > WATCH_MS / 1000) break
    try {
      await heartbeat()
      beats += 1
      if (beats % 10 === 1) console.log(`[beat ${String(t)}s] ok`)
    } catch (e) {
      console.error(`[FAIL] 心跳失联 @ ${String(t)}s: ${String(e).slice(0, 120)}`)
      for (let i = 0; i < 3; i++) {
        await sleep(1000)
        console.error(`[verify +${String(i + 1)}s] ${snapshotProcesses()}`)
      }
      console.error('--- main 日志尾迹 ---')
      try {
        const log = readFileSync(logPath, 'utf-8')
        console.error(log.split('\n').slice(-40).join('\n') || '(空)')
      } catch (e2) {
        console.error(`(日志读取失败: ${String(e2).slice(0, 80)})`)
      }
      killTree()
      process.exit(1)
    }
    await sleep(2000)
  }
  console.log(`[PASS] ${String(WATCH_MS / 1000)}s 心跳全程正常（${String(beats)} 次），未复现挂死`)
  killTree()
  process.exit(0)
} catch (e) {
  console.error(`[FAIL] 未捕获: ${String(e).slice(0, 200)}`)
  killTree()
  process.exit(1)
}
