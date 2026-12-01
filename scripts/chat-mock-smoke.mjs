/**
 * mock 模式活体冒烟（Node 直跑，零依赖：CDP 驱动真实 Electron renderer）。
 * 验证链路：选项目（全局选中单源）→ 新建 draft 会话（恒项目绑定转正）→ composer 输入 →
 * adapter.onNew → IPC chat:send → main mock 事件流（threadId 附加）→ IPC chat:events →
 * 投影折叠 → RuntimeAdapter → primitives 流式渲染 + 工具卡 + abort 收敛。
 *
 * 生命周期自治：spawn Electron（ANFOGAME_CHAT_MODE=mock）→ 等 CDP → 断言序列 → taskkill 按 PID 树杀（R6）。
 * 退出码 0=全过 / 1=失败。运行：node scripts/chat-mock-smoke.mjs（先 pnpm --filter @anfogame/shell build）。
 */

import { spawn } from 'node:child_process'
import { openSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCdp, createReporter, fixtureProject, connectWs, killTree, pickCdpPort, shellDir, waitForCdpPage } from './smoke-lib.mjs'

const { report, results, allPass } = createReporter()

function fail(msg) {
  console.error(`[SMOKE FAIL] ${msg}`)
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
  // 夹具项目（gateway.db 注册行）——会话恒项目绑定：选项目是建会话的前置
  const fixture = fixtureProject('mock-smoke')

  console.log(`=== mock 活体冒烟：启动 Electron（CDP ${String(CDP_PORT)}） ===`)
  const logFd = openSync('nul', 'w')
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CHAT_MODE: 'mock',
      ANFOGAME_CDP_PORT: String(CDP_PORT),
      ANFOGAME_AUTO_EMBED: '0'
    },
    stdio: ['ignore', logFd, logFd],
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}`)

  const page = await waitForCdpPage(CDP_HTTP, fail)
  const ws = await connectWs(page.webSocketDebuggerUrl)
  const { evaluate, waitFor } = createCdp(ws, fail)

  // 0. 布局挂载：gateway sidecar 随 init() projectList 拉起（bun spawn 需数秒），selector 就绪即网关可用
  await waitFor('项目选择器就绪', `document.querySelector('[data-testid="project-selector"]') !== null`, 30000)
  report('壳布局挂载（左列 + 舞台 + 预览）', true)

  // 1. 选项目：打开 ProjectSelectDialog → 点击夹具项目行 → 全局选中生效（会话列表 reload）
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
  report('全局选中项目（ProjectSelectDialog → selectedProjectId 单源）', true)

  // 2. 新建 draft 会话 → 立即选中（占位斜体「新会话」）
  await evaluate(`document.querySelector('[data-testid="session-new"]').click()`)
  await waitFor('draft 会话出现并选中', `(() => {
    const row = document.querySelector('[data-testid="session-row"]')
    return row !== null && row.textContent.includes('新会话')
  })()`, 10000)
  report('draft 会话创建 + 选中', true)

  // 3. Run A：composer 发送 → 流式渲染 + 工具卡 + completed 收敛
  const text = '验证链路消息'
  const filled = await evaluate(`(() => {
    const input = document.querySelector('[data-testid="composer-input"]')
    if (input === null || input.disabled) return false
    input.focus()
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  if (filled !== true) fail('composer 输入失败（不可用或 disabled）')
  await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
  report('composer 发送（onNew → draft 转正 → IPC chat:send）', true)

  // 流式：两次采样整页文本增长（chat:events → 投影 → RuntimeAdapter → primitives）
  const s1 = await evaluate(`document.body.innerText.length`)
  await sleep(500)
  const s2 = await evaluate(`document.body.innerText.length`)
  report('流式渲染（文本随事件流增长）', s2 > s1, `${String(s1)} → ${String(s2)} chars`)

  // 工具卡（echo 完成态）
  const tool = await waitFor(
    'echo 工具卡 + 完成态',
    `(() => {
      const card = document.querySelector('[data-testid="tool-card"]')
      return card === null ? null : card.textContent
    })()`,
    12000
  )
  report('工具卡渲染（tool-fallback 等价）', tool.includes('echo'), String(tool).slice(0, 80))

  // run 收敛：cancel 消失（切回发送态）+ 无发送错误
  await waitFor('run 收敛（切回发送态）', `document.querySelector('[data-testid="composer-send"]') !== null`, 15000)
  const noError = await evaluate(`document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null`)
  report('Run A 收敛无错误条', noError === true)

  // 4. Run B：发送后立即点停止 → aborted 收敛、无悬挂
  await evaluate(`(() => {
    const input = document.querySelector('[data-testid="composer-input"]')
    input.focus()
    input.value = '写一段很长的内容用来测试中止'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
  await sleep(80)
  const cancelled = await evaluate(`(() => {
    const btn = document.querySelector('[data-testid="composer-cancel"]')
    if (btn === null || btn.disabled) return false
    btn.click()
    return true
  })()`)
  report('停止按钮可点（onCancel → IPC chat:abort）', cancelled === true)
  await waitFor('abort 收敛（切回发送态）', `document.querySelector('[data-testid="composer-send"]') !== null`, 15000)
  const noErrorB = await evaluate(`document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null`)
  report('Run B abort 后收敛（无违约错误）', noErrorB === true)

  // 5. 首条消息标题落定（占位「新会话」→ 截断改名）
  const rowText = await evaluate(`document.querySelector('[data-testid="session-row"]')?.textContent ?? ''`)
  report('首条消息标题自动改写（≤24 字）', rowText.includes('验证链路消息'), String(rowText).slice(0, 40))

  const allPass = results.every((r) => r.pass)
  console.log(allPass ? '[SMOKE PASS] mock 活体验证全部通过' : '[SMOKE FAIL] 存在失败项')
  finish(allPass ? 0 : 1)
}

main().catch((e) => fail(`未捕获异常: ${String(e).slice(0, 300)}`))
