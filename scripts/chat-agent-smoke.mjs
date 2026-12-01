/**
 * 全链活体验收脚本（真实付费链路，显式触发）：CDP 驱动真实 Electron 壳（agent 模式，MiniMax M3 写死），
 * 纯壳内走完「选项目 → chat 会话（draft 转正）→ agent 工具调用 → 会话快照持久化 → 项目感知试玩 → 审计记账」。
 *
 * 配置来源：%LOCALAPPDATA%\anfogame\agent-llm.json（{ apiKey }；端点/模型已写死 MiniMax CN + MiniMax-M3）。
 * 付费收敛：单次 chat run（editor_status 一次工具调用 + 收尾总结，约 2-4 次模型请求）；除该 run 外无其他 LLM 请求。
 *
 * 场景（chat agent 工具面已无 project_*，在壳注册的项目上迭代）：夹具项目经 smoke-lib 直插 gateway.db；
 * chat 指令 = 「用 editor_status 查看看护状态并一句话总结」（editor_status 免 godot/编辑器，最省）。
 * 试玩段 = GamePreview Play 收编夹具项目（需 tools/godot 下有 stock Godot）。
 *
 * 前置：pnpm --filter @anfogame/shell build；gateway 8000 端口空闲（壳会自己 spawn sidecar）。
 * 运行：node scripts/chat-agent-smoke.mjs
 */

import { spawn } from 'node:child_process'
import { openSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCdp, createReporter, connectWs, fixtureProject, killTree, pickCdpPort, repoDir, shellDir, waitForCdpPage } from './smoke-lib.mjs'

const cfgPath = join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'agent-llm.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) // { apiKey }
const mainLogPath = join(repoDir, 'scripts', '.agent-smoke-main.log')

const { report, results } = createReporter()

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
  finish(1)
}

let electron = null

function finish(code) {
  if (electron !== null && electron.pid !== undefined) {
    killTree(electron.pid)
  }
  process.exit(code)
}

async function main() {
  const CDP_PORT = await pickCdpPort(fail)
  const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`
  const fixture = fixtureProject('agent-smoke')

  console.log(`=== 全链活体验收（CDP ${String(CDP_PORT)}，MiniMax M3 写死） ===`)
  const logFd = openSync(mainLogPath, 'w')
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CHAT_MODE: 'agent',
      ANFOGAME_CHAT_API_KEY: cfg.apiKey,
      ANFOGAME_CDP_PORT: String(CDP_PORT)
      // 启动无自动收编（原型重写后 App 不再 auto-embed）；试玩为 GamePreview 显式 Play
    },
    stdio: ['ignore', logFd, logFd],
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}（main 日志 → ${mainLogPath}）`)

  const page = await waitForCdpPage(CDP_HTTP, fail, 60000)
  const ws = await connectWs(page.webSocketDebuggerUrl)
  const { evaluate, waitFor } = createCdp(ws, fail)

  // 0. 布局挂载 + gateway sidecar 就绪（init 装载项目列表）
  await waitFor('项目选择器就绪', `document.querySelector('[data-testid="project-selector"]') !== null`, 40000)
  report('壳启动（agent 模式，gateway sidecar 随 init 拉起）', true)

  // 1. 选项目（全局选中 → 推送 gateway = MCP 缺省目标；会话列表 reload）
  await evaluate(`document.querySelector('[data-testid="project-selector"]').click()`)
  await waitFor('项目对话框打开', `document.querySelector('[data-testid="project-option"]') !== null`, 20000)
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-testid="project-option"]')]
    const hit = rows.find((r) => r.textContent.includes(${JSON.stringify(fixture.name)}))
    if (hit === undefined) return false
    hit.click()
    return true
  })()`)
  await waitFor('对话框关闭（选中生效）', `document.querySelector('[data-testid="project-option"]') === null`, 10000)
  report('全局选中夹具项目（selectedProjectId 单源 + gateway 推送）', true)

  // 2. 新建 draft 会话（转正前置）
  await evaluate(`document.querySelector('[data-testid="session-new"]').click()`)
  await waitFor('draft 会话出现', `document.querySelector('[data-testid="session-row"]') !== null`, 10000)
  report('draft 会话创建 + 选中', true)

  // 3. chat 下发（唯一 LLM run，付费收敛点）：editor_status 免 godot，agent 走一次工具调用后收尾
  const prompt = '请调用 editor_status 工具查看当前看护状态，然后用一句话总结结果。除这一个工具外不要调用其他工具。'
  await evaluate(`(() => {
    const input = document.querySelector('[data-testid="composer-input"]')
    input.focus()
    input.value = ${JSON.stringify(prompt)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
  report('chat 下发（editor_status 单工具）', true)

  // 4. 工具卡（M3 reasoning 模型：思考/收尾可能慢，窗口放宽到 420s，每 60s 心跳）
  {
    const deadline = Date.now() + 420_000
    let card = null
    let lastBeat = Date.now()
    for (;;) {
      card = await evaluate(`(() => {
        const cards = [...document.querySelectorAll('[data-testid="tool-card"]')]
        const hit = cards.find((c) => c.textContent.includes('editor_status'))
        return hit === undefined ? null : hit.textContent
      })()`, 15000)
      if (card !== null && card.includes('editor_status')) break
      if (Date.now() - lastBeat > 60_000) {
        lastBeat = Date.now()
        const beat = await evaluate(`document.body.innerText.length`, 10000)
        console.log(`[beat] body text length: ${String(beat)}`)
      }
      if (Date.now() > deadline) fail('editor_status 工具卡超时未出现')
      await sleep(1500)
    }
    report('editor_status 工具卡出现（经 gateway 聚合面，projectId 会话注入）', true)
  }

  // 5. run 收敛（completed）：切回发送态 + 无错误条
  {
    const deadline = Date.now() + 420_000
    let settled = false
    while (Date.now() < deadline) {
      settled = await evaluate(`document.querySelector('[data-testid="composer-send"]') !== null`, 15000)
      if (settled) break
      await sleep(1500)
    }
    if (!settled) fail('run 未收敛（composer 未切回发送态）')
    const noError = await evaluate(
      `document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null`
    )
    report('run 收敛无错误条（completed）', noError === true)
  }

  // 6. 会话快照持久化：thread 列表非空 + select 回投影非空（SSOT = gateway SQLite 往返证明）
  const picked = await evaluate(`(async () => {
    const r = await window.shell.chatThreadsSelect((await window.shell.chatThreadsList()).data[0].id)
    return r.c === 0 ? { title: r.data.thread.title, count: r.data.messages.length, projectId: r.data.thread.projectId } : { error: r.c + ': ' + r.message }
  })()`)
  report(
    '会话快照持久化（SQLite 落盘 + 投影往返 + 项目绑定）',
    typeof picked.count === 'number' && picked.count >= 2 && picked.projectId === fixture.projectId,
    `「${picked.title ?? '?'}」投影 ${String(picked.count ?? 0)} 条 / project=${String(picked.projectId ?? '?').slice(0, 8)}`
  )

  // 7. 项目感知试玩：GamePreview Play 收编夹具项目 → stop（需 stock Godot 就位）
  await evaluate(`document.querySelector('[data-testid="preview-play"]').click()`)
  const stopBtn = await waitFor('实机收编（Stop 按钮出现 = embed 返回）', `document.querySelector('[data-testid="preview-stop"]') !== null`, 90_000)
  report('项目感知试玩（gateway project.path → 直启 → --wid 收编）', stopBtn === true)
  await sleep(1500)
  await evaluate(`document.querySelector('[data-testid="preview-stop"]').click()`)
  await waitFor('停止（回到 Play 态）', `document.querySelector('[data-testid="preview-play"]') !== null`, 15000)

  killTree(electron.pid)
  console.log('[electron] 已退出，开始审计核查（gateway SQLite 只读）')

  // 8. 审计核查：sessions(source=http,agent=shell-chat) + tool_calls(editor_status ok=1) + chat_threads 快照/项目绑定
  let audit
  try {
    const db = new DatabaseSync(join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'gateway.db'), { readOnly: true })
    const sessions = db.prepare("select count(*) as n from sessions where agent = 'shell-chat'").get()
    const calls = db.prepare("select tool, ok from tool_calls where tool = 'editor_status' order by ts desc limit 4").all()
    const threads = db.prepare('select project_id, title, snapshot is not null as has_snap, length(snapshot) as bytes from chat_threads order by updated_at desc limit 3').all()
    db.close()
    audit = { sessions, calls, threads }
  } catch (e) {
    fail(`审计核查查询失败: ${String(e).slice(0, 200)}`)
  }
  const shellSessions = audit.sessions?.n ?? 0
  const statusOk = Array.isArray(audit.calls) && audit.calls.some((c) => c.tool === 'editor_status' && c.ok === 1)
  const snapSaved =
    Array.isArray(audit.threads) && audit.threads.some((t) => t.has_snap === 1 && (t.bytes ?? 0) > 100 && t.project_id === fixture.projectId)
  report('审计记账（shell-chat session + editor_status ok=1）', shellSessions >= 1 && statusOk, `sessions=${String(shellSessions)}`)
  report('快照落库核查（snapshot 非空 + project_id 绑定）', snapSaved, JSON.stringify(audit.threads)?.slice(0, 160))

  const allPass = results.every((r) => r.pass)
  console.log(allPass ? '[SMOKE PASS] 全链活体验收全部通过（选项目 → chat 工具 → 快照 → 试玩 → 审计）' : '[SMOKE FAIL] 存在失败项')
  process.exit(allPass ? 0 : 1)
}

main().catch((e) => fail(`未捕获异常: ${String(e).slice(0, 300)}`))
