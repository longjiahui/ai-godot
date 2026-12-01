/**
 * M3 全链活体验收脚本（真实付费链路，用户已授权）：CDP 驱动真实 Electron 壳（agent 模式），
 * 纯壳内走完「chat 建项目 → test_run → 会话快照持久化 → 项目感知试玩 → 审计记账」。
 *
 * 配置来源：%LOCALAPPDATA%\anfogame\agent-llm.json（key 不回显不落盘）。
 * 付费收敛：单次 chat run（project_create + test_run 两个工具调用 + 收尾总结，约 3-6 次模型请求）；
 * 除该 run 外无其他 LLM 请求。
 *
 * 前置：pnpm --filter @anfogame/shell build；gateway 8000 端口空闲（壳会自己 spawn sidecar）。
 * 运行：node scripts/chat-agent-smoke.mjs
 */

import { spawn, spawnSync } from 'node:child_process'
import { openSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const shellDir = fileURLToPath(new URL('../apps/shell/', import.meta.url))
const repoDir = fileURLToPath(new URL('../', import.meta.url))
const cfgPath = join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'agent-llm.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) // { endpoint, apiKey, model }
const mainLogPath = join(repoDir, 'scripts', '.agent-smoke-main.log')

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

const results = []
function report(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail !== '' ? ` — ${detail}` : ''}`)
}

let electron = null
let ws = null
let msgId = 0
const pending = new Map()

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

function fail(msg) {
  console.error(`[SMOKE FAIL] ${msg}`)
  try {
    const log = readFileSync(mainLogPath, 'utf-8')
    const tail = log.split('\n').slice(-60).join('\n')
    console.error(`--- main 进程日志尾迹（${mainLogPath}，最后 60 行）---`)
    console.error(tail)
  } catch {
    console.error('（无 main 日志）')
  }
  killTree()
  process.exit(1)
}

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression, timeoutMs = 30_000) {
  // CDP 服务器在主进程里：主进程挂死 = evaluate 永挂（M3 排查实测）。超时即判死，不再等待。
  const res = await Promise.race([
    cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
    sleep(timeoutMs).then(() => {
      throw new Error(`CDP evaluate 超时（${String(timeoutMs)}ms）——主进程/renderer 已挂死`)
    })
  ])
  if (res.exceptionDetails !== undefined) {
    const desc = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'unknown'
    throw new Error(`evaluate 失败: ${desc.slice(0, 300)}`)
  }
  return res.result?.value
}

async function waitFor(label, expression, timeoutMs = 30000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs
  let last = undefined
  while (Date.now() < deadline) {
    last = await evaluate(expression)
    if (last) return last
    await sleep(intervalMs)
  }
  return fail(`waitFor 超时: ${label}（最后值: ${JSON.stringify(last)?.slice(0, 200)}）`)
}

async function waitCdpReady(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${CDP_HTTP}/json/list`)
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

function connectWs(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url)
    ws.onopen = () => resolve()
    ws.onerror = (e) => reject(new Error(`WS 错误: ${String(e)}`))
    ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data))
      if (data.id !== undefined && pending.has(data.id)) {
        const { resolve: r, reject: rj } = pending.get(data.id)
        pending.delete(data.id)
        if (data.error !== undefined) rj(new Error(`CDP 错误: ${data.error.message}`))
        else r(data.result)
      }
    }
  })
}

async function sendViaComposer(text) {
  const filled = await evaluate(`(() => {
    const input = document.querySelector('.chat__input')
    if (input === null) return false
    input.focus()
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  if (filled !== true) return false
  // composer 状态经 runtime 传播后才可发送（合并同 tick 点击会撞上 disabled——mock 冒烟同款教训）
  const enabled = await waitFor('发送按钮可用', `document.querySelector('.chat__btn--send') !== null && !document.querySelector('.chat__btn--send').disabled`, 10_000)
  if (enabled !== true) return false
  return evaluate(`(() => { document.querySelector('.chat__btn--send').click(); return true })()`)
}

/** 工具卡文本（名称+状态）列表。 */
const TOOL_CARDS = `[...document.querySelectorAll('.toolcard')].map((c) => ({
  name: c.querySelector('.toolcard__name')?.textContent ?? '',
  status: c.querySelector('.toolcard__status')?.textContent ?? ''
}))`

/** run 收敛：取消按钮不可操作（不存在/disabled/隐藏）+ 无错误条。
 * 注意：assistant-ui 非 running 时 Cancel 可能是 disabled 而非移除（二跑实测 offsetParent 恒非 null，
 * 单看可见性会误判不收敛——main 侧快照已落库证明 run 早已 resolve）。 */
const RUN_SETTLED = `(() => {
  const cancel = document.querySelector('.chat__btn--cancel')
  const cancelIdle = cancel === null || cancel.disabled || cancel.offsetParent === null
  const noError = document.querySelector('.chat__error') === null
  return cancelIdle && noError
})()`

async function main() {
  console.log(`=== M3 全链活体验收（CDP ${String(CDP_PORT)}，真实 LLM：${cfg.model}） ===`)
  const logFd = openSync(mainLogPath, 'w')
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CHAT_MODE: 'agent',
      ANFOGAME_CHAT_BASE_URL: cfg.endpoint,
      ANFOGAME_CHAT_MODEL: cfg.model,
      ANFOGAME_CHAT_API_KEY: cfg.apiKey,
      ANFOGAME_CDP_PORT: String(CDP_PORT)
      // 不设 AUTO_EMBED=0：保留试玩通道（启动时的 demo 自动收编会被后续项目试玩 restart 取代）
    },
    stdio: ['ignore', logFd, logFd],
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}（main 日志 → ${mainLogPath}）`)

  const page = await waitCdpReady()
  await connectWs(page.webSocketDebuggerUrl)
  await cdp('Runtime.enable')

  // 0. M3 布局挂载（项目面板挂载即触发 gateway sidecar ensure）
  await waitFor('项目面板挂载', `document.querySelector('.projects') !== null`)
  await waitFor('chat 面板挂载', `document.querySelector('.chat__input') !== null`)
  report('壳启动（agent 模式，gateway sidecar 随项目面板挂载拉起）', true)

  // 1. chat 下发建项目 + 测试指令（唯一 LLM run，付费收敛点）
  const sent = await sendViaComposer(
    '请创建一个名为 m3-smoke 的新项目（不要自定义路径），然后用 test_run 对它跑一次测试，最后用一句话总结结果。除这两个工具外不要调用其他工具。'
  )
  if (sent !== true) fail('composer 发送失败')
  report('chat 下发（建项目 + test_run）', true)

  // 2. project_create 工具卡（真实 gateway 工具：模板复制 + headless import + boot 冒烟，耗时可达数分钟）
  await waitFor(
    'project_create 工具卡出现',
    `(async () => { const cards = ${TOOL_CARDS}; return cards.some((c) => c.name.includes('project_create')) })()`,
    240_000
  )
  report('project_create 工具调用（经 gateway 聚合面）', true)
  await waitFor(
    'project_create 完成',
    `(async () => { const cards = ${TOOL_CARDS}; return cards.some((c) => c.name.includes('project_create') && c.status.includes('完成')) })()`,
    240_000
  )
  report('project_create 完成（模板 + import + boot 冒烟全过才入库）', true)

  // 3. test_run 工具卡完成（headless 测试）
  await waitFor(
    'test_run 完成',
    `(async () => { const cards = ${TOOL_CARDS}; return cards.some((c) => c.name.includes('test_run') && c.status.includes('完成')) })()`,
    240_000
  )
  report('test_run 完成', true)

  // 4. run 收敛（completed，无错误条）——agent 模式模型收尾可能慢（SDK 完成工具 + MiniMax 推理段），
  // 窗口放宽到 420s；期间每 60s 打一行进度，超时 dump 诊断再判负
  {
    const deadline = Date.now() + 420_000
    let settled = false
    let lastBeat = Date.now()
    while (Date.now() < deadline) {
      settled = await evaluate(RUN_SETTLED, 15_000)
      if (settled) break
      if (Date.now() - lastBeat > 60_000) {
        lastBeat = Date.now()
        const beat = await evaluate(`(() => {
          const msgs = [...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join('|')
          const cancel = document.querySelector('.chat__btn--cancel')
          return { len: msgs.length, cancelIdle: cancel === null || cancel.disabled || cancel.offsetParent === null }
        })()`, 10_000)
        console.log(`[beat] ${JSON.stringify(beat)}`)
      }
      await sleep(1500)
    }
    if (!settled) {
      const diag = await evaluate(`(() => {
        const err = document.querySelector('.chat__error')?.textContent ?? null
        const msgs = [...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join(' | ')
        return { err, tail: msgs.slice(-600), cancelVisible: document.querySelector('.chat__btn--cancel')?.offsetParent !== null }
      })()`, 10_000)
      console.error(`[diag] ${JSON.stringify(diag)?.slice(0, 900)}`)
      fail(`run 未收敛（err=${diag?.err ?? 'null'}）`)
    }
    const errBar = await evaluate(`document.querySelector('.chat__error')?.textContent ?? null`)
    report('run 收敛无错误条（completed）', errBar === null, errBar ?? '')
  }

  // 5. 会话快照持久化：thread 列表非空 + select 回投影非空（SSOT = gateway SQLite 的往返证明）
  const threads = await evaluate(`(async () => { const r = await window.shell.chatThreadsList(); return r.c === 0 ? r.data : { error: r.c + ': ' + r.message } })()`)
  if (!Array.isArray(threads) || threads.length === 0) fail(`thread 列表为空或出错: ${JSON.stringify(threads)?.slice(0, 200)}`)
  const picked = await evaluate(`(async () => { const r = await window.shell.chatThreadsSelect(${JSON.stringify(threads[0].id)}); return r.c === 0 ? { title: r.data.thread.title, count: r.data.messages.length } : { error: r.c + ': ' + r.message } })()`)
  report('会话快照持久化（SQLite 落盘 + 投影往返）', typeof picked.count === 'number' && picked.count >= 2, `「${picked.title ?? '?'}」投影消息 ${String(picked.count ?? 0)} 条`)

  // 6. 项目感知试玩：刷新项目列表 → 找 m3-smoke → 点试玩 → 已收编
  await evaluate(`document.querySelector('.projects__refresh')?.click()`)
  const item = await waitFor(
    '项目列表出现 m3-smoke',
    `(() => {
      const items = [...document.querySelectorAll('.projects__item')]
      const hit = items.find((i) => i.querySelector('.projects__title')?.textContent === 'm3-smoke')
      return hit === undefined ? null : hit.querySelector('.projects__btn--play') !== null
    })()`,
    30_000
  )
  if (item !== true) fail('项目列表未出现 m3-smoke')
  await evaluate(`(() => {
    const items = [...document.querySelectorAll('.projects__item')]
    const hit = items.find((i) => i.querySelector('.projects__title')?.textContent === 'm3-smoke')
    hit.querySelector('.projects__btn--play').click()
    return true
  })()`)
  const badge = await waitFor(
    '试玩收编（已收编徽标）',
    `document.querySelector('.badge')?.textContent === '已收编'`,
    60_000
  )
  report('项目感知试玩（gateway 项目 path → 直启 → --wid 收编）', badge === true)
  // 停止试玩（释放窗口）
  await evaluate(`document.querySelector('.btn--danger')?.click()`)
  await sleep(800)

  killTree()
  console.log('[electron] 已退出，开始审计核查（gateway SQLite 只读）')

  // 7. 审计核查：sessions(source=http,agent=shell-chat) + tool_calls(project_create/test_run ok=1) + chat_threads 快照
  // node:sqlite 只读直查（bun shim 是 .ps1/.cmd，spawnSync 无 shell 执行不了——上一轮实测教训）
  let audit
  try {
    const db = new DatabaseSync(join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'gateway.db'), { readOnly: true })
    const sessions = db.prepare("select count(*) as n from sessions where agent = 'shell-chat'").get()
    const calls = db.prepare("select tool, ok from tool_calls where tool in ('project_create','test_run') order by ts desc limit 8").all()
    const threads = db.prepare('select title, snapshot is not null as has_snap, length(snapshot) as bytes from chat_threads order by updated_at desc limit 3').all()
    db.close()
    audit = { sessions, calls, threads }
  } catch (e) {
    fail(`审计核查查询失败: ${String(e).slice(0, 200)}`)
  }
  const shellSessions = audit.sessions?.n ?? 0
  const createOk = Array.isArray(audit.calls) && audit.calls.some((c) => c.tool === 'project_create' && c.ok === 1)
  const testOk = Array.isArray(audit.calls) && audit.calls.some((c) => c.tool === 'test_run' && c.ok === 1)
  const snapSaved = Array.isArray(audit.threads) && audit.threads.some((t) => t.has_snap === 1 && (t.bytes ?? 0) > 100)
  report('审计记账（shell-chat session + 两工具 ok=1）', shellSessions >= 1 && createOk && testOk, `sessions=${String(shellSessions)}`)
  report('快照落库核查（chat_threads.snapshot 非空）', snapSaved, JSON.stringify(audit.threads)?.slice(0, 160))

  const allPass = results.every((r) => r.pass)
  console.log(allPass ? '[SMOKE PASS] M3 全链活体验收全部通过（纯壳内：建项目 → 测试 → 试玩）' : '[SMOKE FAIL] 存在失败项')
  process.exit(allPass ? 0 : 1)
}

main().catch((e) => fail(`未捕获异常: ${String(e).slice(0, 300)}`))
