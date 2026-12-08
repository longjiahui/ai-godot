/**
 * 全链活体验收脚本（真实付费链路，显式触发）：CDP 驱动真实 Electron（agent 模式，MiniMax M3 写死）。
 * 链路：launcher 选夹具项目 → 启动（workspace 窗 + 配套后台加载）→ 新建会话 →
 * editor_status 工具 run → 快照持久化 → 项目感知试玩 → 审计核查（项目级 gateway.db）。
 *
 * 配置来源：%LOCALAPPDATA%\anfogame\agent-llm.json（{ apiKey }）。
 * 付费收敛：单次 chat run（editor_status 一次工具调用 + 收尾总结，约 2-4 次模型请求）。
 * 前置：pnpm --filter @anfogame/shell build；stock Godot 就位（试玩段）。
 * 运行：node scripts/chat-agent-smoke.mjs
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { connectPage, createReporter, fixtureProject, killTree, pickCdpPort, seedLauncherPaths, shellDir } from './smoke-lib.mjs'

const cfgPath = join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'agent-llm.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) // { apiKey, endpoint?, model? }

const { report, results } = createReporter()

let electron = null
/** chat 全局面隔离根（connectors/mcp/skills 预置落临时目录，零用户配置残留）；退出清理。 */
const smokeHome = mkdtempSync(join(tmpdir(), 'anfogame-agent-smoke-'))

function finish(code) {
  if (electron !== null && electron.pid !== undefined) killTree(electron.pid)
  try {
    rmSync(smokeHome, { recursive: true, force: true })
  } catch {}
  process.exit(code)
}

function fail(msg) {
  console.error(`[SMOKE FAIL] ${msg}`)
  finish(1)
}

async function main() {
  const CDP_PORT = await pickCdpPort(fail)
  const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`
  const fixture = fixtureProject('agent-smoke')

  console.log(`=== 全链活体验收（CDP ${String(CDP_PORT)}，MiniMax M3 写死） ===`)
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CHAT_MODE: 'agent',
      ANFOGAME_USER_DIR: smokeHome,
      ANFOGAME_CDP_PORT: String(CDP_PORT)
    },
    stdio: 'ignore',
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}`)

  // 0. launcher 页就绪 → 预种清单 → 重载 → 行出现
  let { evaluate, waitFor } = await connectPage(CDP_HTTP, 'page=launcher')
  await waitFor('launcher 页挂载', `document.querySelector('[data-testid="launcher-create"]') !== null`, 40000)
  await seedLauncherPaths({ evaluate }, [fixture.dir])
  ;({ evaluate, waitFor } = await connectPage(CDP_HTTP, 'page=launcher'))
  await waitFor(
    '夹具项目行出现',
    `(() => {
      const rows = [...document.querySelectorAll('[data-testid="launcher-row"]')]
      return rows.some((r) => r.textContent.includes(${JSON.stringify(fixture.name)}) && r.textContent.includes('启动'))
    })()`,
    15000
  )
  report('manager 页：夹具项目登记入列', true)

  // 1. 启动项目 → workspace 窗（gateway spawn + editor_start 后台常驻）
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-testid="launcher-row"]')]
    const hit = rows.find((r) => r.textContent.includes(${JSON.stringify(fixture.name)}))
    hit.querySelector('[data-testid="launcher-launch"]').click()
    return true
  })()`)
  const wsPage = await waitForCdpPage(CDP_HTTP, fail, 30000, `projectId=${fixture.projectId}`)
  if (!wsPage.url.includes(`projectId=${fixture.projectId}`)) fail(`workspace 窗 projectId 不匹配: ${wsPage.url}`)
  ;({ evaluate, waitFor } = await connectPage(CDP_HTTP, `projectId=${fixture.projectId}`))
  report('启动项目（workspace 窗 + 配套 boot 绑定）', true)

  // 2. 新建 draft 会话
  await waitFor('session 新建可用', `(() => { const b = document.querySelector('[data-testid="session-new"]'); return b !== null && !b.disabled })()`, 20000)
  await evaluate(`document.querySelector('[data-testid="session-new"]').click()`)
  await waitFor(
    'draft 会话出现',
    `(() => {
      const row = document.querySelector('[data-testid="session-row"]')
      return row !== null && row.textContent.includes('新会话')
    })()`,
    10000
  )
  report('draft 会话创建 + 选中', true)

  // 2.5 连接预置（chat 连接 = 发送时由选择器指定）：经 preload IPC 建 connector（默认启用，
  // 落临时 ANFOGAME_USER_DIR）；唯一启用连接 → 选择器缺省自动选中（localStorage 残值回落首个启用）
  {
    const seedJs = `(async () => {
      const save = await window.shell.chatConnectorSave({
        name: 'smoke-minimax',
        providerId: 'minimax-cn',
        customModels: [${JSON.stringify(cfg.model ?? 'MiniMax-M3')}],
        apiKey: ${JSON.stringify(cfg.apiKey)}${cfg.endpoint !== undefined ? `,\n        baseUrl: ${JSON.stringify(cfg.endpoint)}` : ''}
      })
      if (save.c !== 0) return { error: save.c + ': ' + save.message }
      const list = await window.shell.chatConnectors()
      if (list.c !== 0) return { error: list.c + ': ' + list.message }
      const hit = list.data.find((x) => x.name === 'smoke-minimax')
      if (hit === undefined) return { error: 'connector missing after save' }
      return { ok: true, id: hit.id, models: hit.models, masked: hit.apiKeyMasked, enabled: hit.enabled }
    })()`
    const seeded = await evaluate(`(${seedJs})()`, 15000)
    if (seeded?.ok !== true) fail(`connector 预置失败: ${JSON.stringify(seeded)}`)
    report('connector 预置（IPC 全链，默认启用 + 掩码回显）', seeded.enabled === true, `apiKey=${String(seeded.masked ?? '?')}`)

    // 选择器缺省选中（模型选择器 per-send 语义的 UI 面）：唯一启用连接自动入选（选项 = 连接::模型 复合值）
    const wantValue = `${String(seeded.id)}::${String(seeded.models?.[0] ?? '')}`
    const selector = await evaluate(
      `(() => { const s = document.querySelector('[data-testid="model-selector"]'); return s === null ? null : { value: s.value, disabled: s.disabled } })()`,
      15000
    )
    report(
      '模型选择器自动选中预置连接+模型',
      selector !== null && selector.value === wantValue && selector.disabled === false,
      `value=${String(selector?.value ?? '?')}`
    )
  }

  // 3. chat 下发（唯一 LLM run，付费收敛点）：editor_status 免 godot，单工具调用后收尾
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

  // 4. 工具卡（M3 reasoning 模型收尾可能慢：窗口 420s，60s 心跳）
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
    report('editor_status 工具卡出现（gateway 聚合面，boot 绑定项目）', true)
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

  // 6. 会话快照持久化：thread 列表/详情往返 + 项目绑定断言（SSOT = 项目级 gateway.db）
  const picked = await evaluate(`(async () => {
    const r = await window.shell.chatThreadsSelect((await window.shell.chatThreadsList()).data[0].id)
    return r.c === 0 ? { title: r.data.thread.title, count: r.data.messages.length, projectId: r.data.thread.projectId } : { error: r.c + ': ' + r.message }
  })()`)
  report(
    '会话快照持久化（项目级 SQLite 往返 + 项目绑定）',
    typeof picked.count === 'number' && picked.count >= 2 && picked.projectId === fixture.projectId,
    `「${picked.title ?? '?'}」投影 ${String(picked.count ?? 0)} 条 / project=${String(picked.projectId ?? '?').slice(0, 8)}`
  )

  // 7. 项目感知试玩：GamePreview Play 收编夹具项目 → stop（需 stock Godot 就位）
  //    右列预览入口已移除（2026-12-08，组件留盘未挂载）→ 无 preview-play 则跳过本步，不判失败
  if ((await evaluate(`document.querySelector('[data-testid="preview-play"]') !== null`)) === true) {
    await evaluate(`document.querySelector('[data-testid="preview-play"]').click()`)
    const stopBtn = await waitFor('实机收编（Stop 按钮出现 = embed 返回）', `document.querySelector('[data-testid="preview-stop"]') !== null`, 90_000)
    report('项目感知试玩（gateway project.path → 直启 → --wid 收编）', stopBtn === true)
    await sleep(1500)
    await evaluate(`document.querySelector('[data-testid="preview-stop"]').click()`)
    await waitFor('停止（回到 Play 态）', `document.querySelector('[data-testid="preview-play"]') !== null`, 15000)
  } else {
    console.log('[skip] workspace 无实机预览入口（GamePreview 未挂载），跳过第 7 步')
  }

  killTree(electron.pid)
  console.log('[electron] 已退出，开始审计核查（项目级 gateway.db 只读）')

  // 8. 审计核查：sessions(agent=shell-chat) + tool_calls(editor_status ok=1) + chat_threads 快照/项目绑定
  let audit
  try {
    const db = new DatabaseSync(join(fixture.dir, '.anfogame', 'gateway.db'), { readOnly: true })
    const sessions = db.prepare("select count(*) as n from sessions where agent = 'shell-chat'").get()
    const calls = db.prepare("select tool, ok from tool_calls where tool = 'editor_status' order by ts desc limit 4").all()
    const threads = db.prepare('select project_id, snapshot is not null as has_snap, length(snapshot) as bytes from chat_threads order by updated_at desc limit 3').all()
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
  console.log(allPass ? '[SMOKE PASS] 全链活体验收全部通过（launcher → 项目配套 → chat 工具 → 快照 → 试玩 → 审计）' : '[SMOKE FAIL] 存在失败项')
  process.exit(allPass ? 0 : 1)
}

main().catch((e) => fail(`未捕获异常: ${String(e).slice(0, 300)}`))
