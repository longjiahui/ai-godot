/**
 * mock 模式活体冒烟（Node 直跑，零依赖：CDP 驱动真实 Electron renderer）。
 * 验证链路：composer 输入 → adapter.onNew → IPC chat:send → main mock 事件流 →
 * IPC chat:events → 折叠 store → RuntimeAdapter → primitives 流式渲染 + 工具卡 + abort 收敛。
 *
 * 生命周期自治：spawn Electron（ANFOGAME_CHAT_MODE=mock + --remote-debugging-port）→
 * 等 CDP → 断言序列 → taskkill 按 PID 树杀（R6）。退出码 0=全过 / 1=失败。
 *
 * 运行：node scripts/chat-mock-smoke.mjs（先 pnpm --filter @anfogame/shell build）
 */

import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const shellDir = fileURLToPath(new URL('../apps/shell/', import.meta.url))

/**
 * CDP 端口：每次运行随机选（9000-9999 内未占用者）——固定端口的僵尸实例会截胡
 * CDP 连接，让冒烟驱动一个 IPC 已死旧实例（实测教训：随机端口 + 退出前同步树杀）。
 */
async function pickCdpPort() {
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

const CDP_PORT = await pickCdpPort()
const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`

const results = []
function report(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail !== '' ? ` — ${detail}` : ''}`)
}

function fail(msg) {
  console.error(`[SMOKE FAIL] ${msg}`)
  dumpDiagnostics().catch(() => {})
  finish(1)
}

let electron = null
let ws = null
let msgId = 0
const pending = new Map()

function finish(code) {
  if (electron !== null && electron.pid !== undefined) {
    // 同步树杀（spawn 异步 + 立即 process.exit 会竞态泄漏僵尸实例——实测教训）
    spawnSync('taskkill', ['/PID', String(electron.pid), '/T', '/F'], { stdio: 'ignore', shell: true })
  }
  try {
    ws?.close()
  } catch {
    /* noop */
  }
  process.exit(code)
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

/** Node 侧轮询页面表达式直到 truthy。 */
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

async function dumpDiagnostics() {
  try {
    const html = await evaluate(`document.querySelector('.chat')?.innerHTML?.slice(0, 1500) ?? '(no .chat)'`)
    console.log(`[diag] .chat innerHTML: ${html}`)
  } catch {
    /* noop */
  }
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
  const ok = await evaluate(`(() => {
    const input = document.querySelector('.chat__input')
    if (input === null) return false
    input.focus()
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  if (!ok) fail('找不到 composer 输入框（.chat__input）')
  const clicked = await evaluate(`(() => {
    const btn = document.querySelector('.chat__btn--send')
    if (btn === null) return 'missing'
    if (btn.disabled) return 'disabled'
    btn.click()
    return 'ok'
  })()`)
  if (clicked !== 'ok') fail(`发送按钮不可点（${clicked}）`)
}

async function main() {
  console.log(`=== mock 活体冒烟：启动 Electron（CDP ${String(CDP_PORT)}） ===`)
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CHAT_MODE: 'mock',
      ANFOGAME_CDP_PORT: String(CDP_PORT),
      ANFOGAME_AUTO_EMBED: '0'
    },
    stdio: 'ignore',
    shell: true
  })
  console.log(`electron pid: ${electron.pid}`)

  const page = await waitCdpReady()
  await connectWs(page.webSocketDebuggerUrl)
  await cdp('Runtime.enable')
  console.log('CDP 已连接 renderer')

  // 0. chat 面板挂载（AuiProvider + primitives 链路活体）+ 项目面板/会话条挂载（M3 布局）
  await waitFor('chat 面板挂载', `document.querySelector('.chat') !== null && document.querySelector('.chat__input') !== null`)
  await waitFor('项目面板挂载', `document.querySelector('.projects') !== null`)
  await waitFor('会话条挂载（mock 内存会话）', `document.querySelector('.threads__chip') !== null`)
  report('M3 布局（项目面板 + 会话条 + chat）', true)

  // 0.5 会话条 mock 行为：新建（内存假会话 + 自动选中）→ 出现 --active 高亮
  const newBtn = await evaluate(`(() => {
    const btn = document.querySelector('.threads__new')
    if (btn === null) return false
    btn.click()
    return true
  })()`)
  if (newBtn !== true) fail('找不到会话新建按钮（.threads__new）')
  await waitFor('新建会话后出现选中态 chip', `document.querySelector('.threads__chip--active') !== null`)
  const noThreadError = await evaluate(`document.querySelector('.threads__error') === null`)
  report('thread 新建 + 选中（mock 内存假会话，无错误条）', noThreadError === true)

  // 1. Run A：composer 发送 → 流式渲染 + 工具卡 + completed 收敛
  await sendViaComposer('验证链路消息')
  const t0 = Date.now()
  report('composer 发送（onNew → IPC chat:send）', true)

  // user 消息渲染（onNew 本地 append 路径）
  await waitFor('user 消息渲染', `(() => {
    const msgs = [...document.querySelectorAll('.chat__msg')]
    return msgs.some((m) => m.textContent.includes('验证链路消息'))
  })()`)
  report('user 消息本地渲染', true)

  // 流式：两次采样文本增长（chat:events → 折叠 → RuntimeAdapter → primitives）
  const s1 = await evaluate(`[...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join('|').length`)
  await sleep(400)
  const s2 = await evaluate(`[...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join('|').length`)
  report('流式渲染（文本随事件流增长）', s2 > s1, `${s1} → ${s2} chars`)

  // 工具卡（P0-vue-4：tool-call part → ToolCard）
  const tool = await waitFor(
    'echo 工具卡 + 完成态',
    `(() => {
      const card = document.querySelector('.toolcard')
      if (card === null) return null
      return { name: card.querySelector('.toolcard__name')?.textContent ?? '', status: card.querySelector('.toolcard__status')?.textContent ?? '' }
    })()`,
    12000
  )
  report('工具卡渲染（tool-fallback 等价）', tool.name.includes('echo') && tool.status.includes('完成'), `${tool.name.trim()} / ${tool.status.trim()}`)

  // run 收敛：无执行中状态残留 + 错误条不出现
  await sleep(300)
  const settled = await evaluate(`(() => {
    const err = document.querySelector('.chat__error')
    const cancel = document.querySelector('.chat__btn--cancel')
    return { errorText: err?.textContent ?? null, cancelVisible: cancel !== null && !cancel.closest('[style*="display: none"]') }
  })()`)
  report('Run A 收敛无错误条', settled.errorText === null, settled.errorText === null ? `${Date.now() - t0}ms` : settled.errorText)

  // 2. Run B：发送后立即点停止 → run 有终态、无悬挂
  await sendViaComposer('写一段很长的内容用来测试中止')
  await sleep(60)
  const clicked = await evaluate(`(() => {
    const btn = document.querySelector('.chat__btn--cancel')
    if (btn === null || btn.disabled) return false
    btn.click()
    return true
  })()`)
  report('停止按钮可点（onCancel → IPC chat:abort）', clicked === true)
  await sleep(700)
  const settledB = await evaluate(`(() => {
    const msgs = [...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join('|')
    return { len: msgs.length, errorText: document.querySelector('.chat__error')?.textContent ?? null }
  })()`)
  // 收敛判定：终态后文本不再增长（采两次），且无违约错误条（aborted 合法收敛不含违约）
  await sleep(400)
  const settledB2 = await evaluate(`[...document.querySelectorAll('.chat__msg')].map((m) => m.textContent).join('|').length`)
  report('Run B abort 后收敛（文本停止增长，无违约错误）', settledB2 === settledB.len && settledB.errorText === null, `len=${settledB.len}→${settledB2}`)

  const allPass = results.every((r) => r.pass)
  console.log(allPass ? '[SMOKE PASS] mock 活体验证全部通过' : '[SMOKE FAIL] 存在失败项')
  finish(allPass ? 0 : 1)
}

main().catch((e) => fail(`未捕获异常: ${String(e).slice(0, 300)}`))
