/**
 * 活体冒烟共享库（chat-mock-smoke / chat-agent-smoke 共用）：
 * - CDP 连接与断言原语（随机端口防僵尸实例截胡——实测教训）；
 * - 夹具项目：gateway.db 直插 projects 行（建表语句与 apps/gateway/src/db/client.ts DDL 同步）；
 *   壳启动后 gateway openDb 的 CREATE TABLE IF NOT EXISTS 会与此合并。
 * - Electron 生命周期：spawn + taskkill 同步树杀（异步 spawn + 立即 exit 竞态泄漏——实测教训）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

export const repoDir = fileURLToPath(new URL('../', import.meta.url))
export const shellDir = fileURLToPath(new URL('../apps/shell/', import.meta.url))

export function createReporter() {
  const results = []
  return {
    results,
    report(name, pass, detail = '') {
      results.push({ name, pass })
      console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail !== '' ? ` — ${detail}` : ''}`)
    },
    allPass() {
      return results.every((r) => r.pass)
    }
  }
}

export async function pickCdpPort(fail) {
  for (let i = 0; i < 10; i++) {
    const port = 9000 + Math.floor(Math.random() * 1000)
    try {
      await fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal: AbortSignal.timeout(500) })
    } catch {
      return port // 无响应 = 空闲
    }
  }
  return fail('无法选择空闲 CDP 端口（9000-9999 全被占用？）')
}

export async function waitForCdpPage(cdpHttp, fail, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${cdpHttp}/json/list`)
      const targets = (await res.json()).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl !== undefined)
      const page = targets.find((t) => t.url.includes('index.html')) ?? targets[0]
      if (page !== undefined) return page
    } catch {
      /* electron 未就绪 */
    }
    await sleep(400)
  }
  return fail('CDP 端点超时未就绪')
}

export function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.onopen = () => resolve(ws)
    ws.onerror = (e) => reject(new Error(`WS 错误: ${String(e)}`))
  })
}

/** CDP 客户端：evaluate / waitFor（页面表达式轮询直至 truthy）。 */
export function createCdp(ws, fail) {
  let msgId = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const data = JSON.parse(String(m.data))
    if (data.id !== undefined && pending.has(data.id)) {
      const { resolve: r, reject: rj } = pending.get(data.id)
      pending.delete(data.id)
      if (data.error !== undefined) rj(new Error(`CDP 错误: ${data.error.message}`))
      else r(data.result)
    }
  }
  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++msgId
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async function evaluate(expression) {
    const res = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails !== undefined) {
      const desc = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'unknown'
      throw new Error(`evaluate 失败: ${desc.slice(0, 300)}`)
    }
    return res.result?.value
  }
  async function waitFor(label, expression, timeoutMs = 15000, intervalMs = 150) {
    const deadline = Date.now() + timeoutMs
    let last = undefined
    while (Date.now() < deadline) {
      last = await evaluate(expression)
      if (last) return last
      await sleep(intervalMs)
    }
    return fail(`waitFor 超时: ${label}（最后值: ${JSON.stringify(last)?.slice(0, 200)}）`)
  }
  return { cdp, evaluate, waitFor }
}

/** killTree：按显式 PID 同步树杀（R6；不按镜像名扫杀）。 */
export function killTree(pid) {
  if (pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', shell: true })
  }
}

/**
 * 夹具项目：临时目录落一个最小 Godot 项目（含 project.godot）+ gateway.db 注册行。
 * 返回 { dir, projectId, name }。建表语句与 gateway DDL 保持同步（IF NOT EXISTS 幂等合并）。
 */
export function fixtureProject(name) {
  const anfoDir = path.join(process.env.LOCALAPPDATA ?? '', 'anfogame')
  mkdirSync(anfoDir, { recursive: true })
  const dbPath = path.join(anfoDir, 'gateway.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_opened_at TEXT NOT NULL,
    archived_at TEXT
  );`)
  const dir = path.join(anfoDir, 'smoke-fixtures', `${name}-${Date.now().toString(36)}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'project.godot'),
    'config_version=5\n\n[application]\n\nconfig/name="SmokeFixture"\nrun/main_scene="res://scenes/main.tscn"\nconfig/features=PackedStringArray("4.7")\n',
    'utf-8'
  )
  mkdirSync(path.join(dir, 'scenes'), { recursive: true })
  writeFileSync(path.join(dir, 'scenes', 'main.tscn'), '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n', 'utf-8')
  const projectId = randomUUID()
  const now = new Date().toISOString()
  db.prepare('INSERT INTO projects (id, name, description, path, created_at, last_opened_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    projectId,
    name,
    'smoke fixture',
    path.resolve(dir),
    now,
    now,
    null
  )
  db.close()
  if (!existsSync(dir)) throw new Error('夹具目录创建失败')
  return { dir, projectId, name }
}
