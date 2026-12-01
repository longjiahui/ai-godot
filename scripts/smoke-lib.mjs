/**
 * 活体冒烟共享库（chat-mock-smoke / chat-agent-smoke 共用）：
 * - CDP 连接与断言原语（随机端口防僵尸实例截胡——实测教训）；多窗：按 URL 片段取页并各自建客户端。
 * - 夹具项目：项目即目录——<dir>/project.godot + .anfogame/project.json（gateway boot 绑定与
 *   chat_threads.project_id 的事实源）；launcher 清单经 localStorage 预种（CDP evaluate + 重载）。
 * - Electron 生命周期：spawn + taskkill 同步树杀（异步 spawn + 立即 exit 竞态泄漏——实测教训）。
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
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

export async function waitForCdpPage(cdpHttp, fail, timeoutMs = 40000, urlPart = '') {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${cdpHttp}/json/list`)
      const targets = (await res.json()).filter(
        (t) => t.type === 'page' && t.webSocketDebuggerUrl !== undefined && t.url.includes(urlPart)
      )
      const page = targets[0]
      if (page !== undefined) return page
    } catch {
      /* electron 未就绪 */
    }
    await sleep(400)
  }
  return fail(`CDP 端点超时未就绪（urlPart=${urlPart || 'any'}）`)
}

export function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.onopen = () => resolve(ws)
    ws.onerror = (e) => reject(new Error(`WS 错误: ${String(e)}`))
  })
}

/** CDP 客户端：evaluate / waitFor（页面表达式轮询直至 truthy）。每次连接新建（多窗各自一条 WS）。 */
export function createCdp(ws) {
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
  async function evaluate(expression, timeoutMs = 30000) {
    const res = await Promise.race([
      cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
      sleep(timeoutMs).then(() => {
        throw new Error(`CDP evaluate 超时（${String(timeoutMs)}ms）`)
      })
    ])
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
    throw new Error(`waitFor 超时: ${label}（最后值: ${JSON.stringify(last)?.slice(0, 200)}）`)
  }
  return { cdp, evaluate, waitFor }
}

/** 连接指定页（按 URL 片段筛选）并建客户端；重载后可重调用（换新 WS）。 */
export async function connectPage(cdpHttp, urlPart) {
  const page = await waitForCdpPage(cdpHttp, (msg) => {
    throw new Error(msg)
  }, 40000, urlPart)
  const ws = await connectWs(page.webSocketDebuggerUrl)
  const client = createCdp(ws)
  await client.cdp('Runtime.enable')
  return { page, ws, ...client }
}

/** killTree：按显式 PID 同步树杀（R6；不按镜像名扫杀）。 */
export function killTree(pid) {
  if (pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', shell: true })
  }
}

/**
 * 夹具项目（项目即目录）：<dir>/project.godot + scenes/main.tscn + .anfogame/project.json
 * （id=randomUUID——workspace 会话/审计归属的事实源）。返回 { dir, projectId, name }。
 */
export function fixtureProject(name) {
  const dir = path.join(process.env.TEMP ?? process.env.TMP ?? '.', `anfogame-smoke-${name}-${Date.now().toString(36)}`)
  mkdirSync(path.join(dir, 'scenes'), { recursive: true })
  mkdirSync(path.join(dir, '.anfogame'), { recursive: true })
  writeFileSync(
    path.join(dir, 'project.godot'),
    'config_version=5\n\n[application]\n\nconfig/name="SmokeFixture"\nrun/main_scene="res://scenes/main.tscn"\nconfig/features=PackedStringArray("4.7")\n',
    'utf-8'
  )
  writeFileSync(path.join(dir, 'scenes', 'main.tscn'), '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n', 'utf-8')
  const projectId = randomUUID()
  const meta = { id: projectId, name, description: 'smoke fixture', path: path.resolve(dir), createdAt: new Date().toISOString() }
  writeFileSync(path.join(dir, '.anfogame', 'project.json'), JSON.stringify(meta, null, 2), 'utf-8')
  return { dir: path.resolve(dir), projectId, name }
}

/** launcher 清单预种：localStorage 写入路径列表（页面重载后生效——由脚本驱动 reload）。 */
export function seedLauncherPaths(client, dirs) {
  return client.evaluate(`localStorage.setItem('anfogame.project-paths', JSON.stringify(${JSON.stringify(dirs)}))`)
}
