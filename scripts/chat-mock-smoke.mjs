/**
 * mock 模式活体冒烟（Node 直跑，零依赖：CDP 驱动真实 Electron）。
 * 链路：launcher（清单先备份清洗 → 预种 → 显式 reload——launcher 行只在挂载期读 localStorage，
 * seed 后必须重载——→ 行渲染）→ 启动项目（workspace 窗，配套后台加载）→ 新建 draft 会话 →
 * composer 发送 → IPC chat:send → main mock 事件流（threadId 附加）→ 投影折叠 → 流式渲染 + 工具卡 +
 * abort 收敛 + 首条消息标题落定 + 多会话并行（双会话同时 run：双指示、threadId 分流不串台、定向 abort）。
 *
 * 生命周期自治：spawn Electron（ANFOGAME_CHAT_MODE=mock）→ taskkill 按 PID 树杀（R6）；
 * 清单备份还原（不污染真实清单）+ 夹具目录 finally 必清理。
 * 运行：node scripts/chat-mock-smoke.mjs（先 pnpm --filter @anfogame/shell build）
 */

import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createReporter, connectPage, fixtureProject, killTree, pickCdpPort, seedLauncherPaths, shellDir, waitForCdpPage } from './smoke-lib.mjs'

const { report, results } = createReporter()

let electron = null
let fixtureDir = null

async function main() {
  const CDP_PORT = await pickCdpPort((m) => {
    throw new Error(m)
  })
  const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`
  const fixture = fixtureProject('mock-smoke')
  fixtureDir = fixture.dir
  let exitCode = 1

  console.log(`=== mock 活体冒烟：启动 Electron（CDP ${String(CDP_PORT)}） ===`)
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: { ...process.env, ANFOGAME_CHAT_MODE: 'mock', ANFOGAME_CDP_PORT: String(CDP_PORT) },
    stdio: 'ignore',
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}`)

  try {
    // 0. launcher 页就绪 → 备份并清洗清单（剥历史冒烟残留，跑完还原）→ 预种 → 显式 reload
    //    → 行出现（重载后页面以预种清单挂载装载）
    let { evaluate, waitFor } = await connectPage(CDP_HTTP, 'page=launcher')
    await waitFor('launcher 页挂载', `document.querySelector('[data-testid="launcher-create"]') !== null`, 30000)
    const savedListJson = await evaluate(`(() => {
      const raw = localStorage.getItem('anfogame.project-paths')
      const arr = raw === null ? [] : JSON.parse(raw).filter((p) => !p.includes('anfogame-smoke-'))
      return JSON.stringify(arr)
    })()`)
    await seedLauncherPaths({ evaluate }, [fixture.dir])
    await evaluate(`location.reload()`)
    ;({ evaluate, waitFor } = await connectPage(CDP_HTTP, 'page=launcher')) // 重载后换新 WS
    await waitFor(
      '夹具项目行出现',
      `(() => {
        const rows = [...document.querySelectorAll('[data-testid="launcher-row"]')]
        return rows.some((r) => r.textContent.includes(${JSON.stringify(fixture.name)}) && r.textContent.includes('启动'))
      })()`,
      15000
    )
    report('manager 页：清单发现（localStorage + project.json）', true)

    // 1. 启动项目 → workspace 窗打开（配套后台：gateway spawn + editor_start；不阻塞断言）
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-testid="launcher-row"]')]
      const hit = rows.find((r) => r.textContent.includes(${JSON.stringify(fixture.name)}))
      hit.querySelector('[data-testid="launcher-launch"]').click()
      return true
    })()`)
    const wsPage = await waitForCdpPage(CDP_HTTP, (m) => {
      throw new Error(m)
    }, 30000, 'projectId=')
    if (!wsPage.url.includes(`projectId=${fixture.projectId}`)) throw new Error(`workspace 窗 projectId 不匹配: ${wsPage.url}`)
    ;({ evaluate, waitFor } = await connectPage(CDP_HTTP, `projectId=${fixture.projectId}`))
    report('启动项目（manager → workspace 窗，projectId 入参）', true)

    // 2. 新建 draft 会话 → 立即选中
    await waitFor('session 新建可用', `(() => { const b = document.querySelector('[data-testid="session-new"]'); return b !== null && !b.disabled })()`, 20000)
    await evaluate(`document.querySelector('[data-testid="session-new"]').click()`)
    await waitFor(
      'draft 会话出现并选中',
      `(() => {
        const row = document.querySelector('[data-testid="session-row"]')
        return row !== null && row.textContent.includes('新会话')
      })()`,
      10000
    )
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
    if (filled !== true) throw new Error('composer 输入失败（不可用或 disabled）')
    await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
    report('composer 发送（onNew → draft 转正 → IPC chat:send）', true)

    const s1 = await evaluate(`document.body.innerText.length`)
    await sleep(500)
    const s2 = await evaluate(`document.body.innerText.length`)
    report('流式渲染（文本随事件流增长）', s2 > s1, `${String(s1)} → ${String(s2)} chars`)

    const tool = await waitFor(
      'echo 工具卡 + 完成态',
      `(() => {
        const card = document.querySelector('[data-testid="tool-card"]')
        return card === null ? null : card.textContent
      })()`,
      12000
    )
    report('工具卡渲染（tool-fallback 等价）', tool.includes('echo'), String(tool).slice(0, 80))

    await waitFor('run 收敛（切回发送态）', `document.querySelector('[data-testid="composer-send"]') !== null`, 15000)
    const noError = await evaluate(
      `document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null`
    )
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
    const noErrorB = await evaluate(
      `document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null`
    )
    report('Run B abort 后收敛（无违约错误）', noErrorB === true)

    // 5. 首条消息标题落定（占位「新会话」→ 截断改名）
    const rowText = await evaluate(`document.querySelector('[data-testid="session-row"]')?.textContent ?? ''`)
    report('首条消息标题自动改写（≤24 字）', rowText.includes('验证链路消息'), String(rowText).slice(0, 40))

    // 6. 多会话并行：会话甲运行中新建会话乙并发送 → 双指示互现、事件不串台 → abort 乙、甲自然收敛
    //    （旧实现：运行中新建会话/发送被 E_CHAT_RUNNING 拒绝——本节即该回归的活体断言）
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="composer-input"]')
      input.focus()
      input.value = '并行会话甲的专属文本'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
    await waitFor(
      '会话甲运行态（停止钮 + 单运行指示）',
      `(() => {
        const running = document.querySelectorAll('[data-testid="session-running"]')
        return document.querySelector('[data-testid="composer-cancel"]') !== null && running.length === 1 ? true : null
      })()`,
      10000
    )
    report('会话甲进入运行态（composer-cancel + 单运行指示）', true)

    await evaluate(`document.querySelector('[data-testid="session-new"]').click()`)
    await waitFor(
      '运行中新建会话乙 draft 选中（放行）',
      `(() => {
        const rows = [...document.querySelectorAll('[data-testid="session-row"]')]
        const cur = rows.find((r) => r.getAttribute('aria-current') === 'true')
        return cur !== null && cur.textContent.includes('新会话') && rows.length === 2 ? true : null
      })()`,
      10000
    )
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="composer-input"]')
      input.focus()
      input.value = '并行会话乙的专属文本'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await evaluate(`document.querySelector('[data-testid="composer-send"]').click()`)
    await waitFor(
      '双会话同时运行（运行指示 ×2）',
      `document.querySelectorAll('[data-testid="session-running"]').length === 2 ? true : null`,
      10000
    )
    report('运行中新建会话乙并发送（两会话并行 run）', true)

    const bStage = await evaluate(
      `(() => {
        const t = document.body.innerText
        return t.includes('并行会话乙的专属文本') && !t.includes('并行会话甲的专属文本')
      })()`
    )
    report('乙舞台无甲内容（threadId 分流不串台）', bStage === true)

    // 切回甲续流验证（abort 定向 = 停当前选中会话，故先切回甲看一眼再切乙中止）
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-testid="session-row"]')]
      const hit = rows.find((r) => r.textContent.includes('验证链路消息'))
      hit.click()
      return true
    })()`)
    await waitFor('切回甲（在途 run 续流，停止钮在）', `document.querySelector('[data-testid="composer-cancel"]') !== null ? true : null`, 10000)
    // mock 边界（DESIGN §8.2）：mock 无活投影，切走后不回放前半段——切回甲的断言 = 无乙内容（分流）
    // + 续流继续积累（停止钮仍在即 run 归属正确）；agent 模式的活投影回放由 selectThread/resumeLiveRun 机制承担
    const aStage = await evaluate(
      `(() => {
        const t = document.body.innerText
        return !t.includes('并行会话乙的专属文本')
      })()`
    )
    report('切回甲：舞台无乙内容（续流游标按 threadId 重对齐）', aStage === true)

    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-testid="session-row"]')]
      const hit = rows.find((r) => r.textContent.includes('新会话') || r.textContent.includes('并行会话乙'))
      hit.click()
      return true
    })()`)
    await waitFor('切到乙（停止钮可用）', `(() => {
      const b = document.querySelector('[data-testid="composer-cancel"]')
      return b !== null && !b.disabled ? true : null
    })()`, 10000)
    await evaluate(`document.querySelector('[data-testid="composer-cancel"]').click()`)
    await waitFor('乙 abort 收敛（切回发送态）', `document.querySelector('[data-testid="composer-send"]') !== null`, 15000)
    await waitFor(
      '并行剧本全收敛（指示清零 + 无错误条）',
      `(() => {
        const noErr = document.querySelector('[data-testid="stage-send-error"]') === null && document.querySelector('[data-testid="sidebar-error"]') === null
        return noErr && document.querySelectorAll('[data-testid="session-running"]').length === 0
      })()`,
      20000
    )
    report('并行收敛：乙 aborted、甲自然完成、指示清零', true)

    // 7. 清单还原（清洗后的真实列表，不含冒烟夹具）
    await evaluate(`localStorage.setItem('anfogame.project-paths', ${JSON.stringify(savedListJson)})`)

    exitCode = results.every((r) => r.pass) ? 0 : 1
    console.log(exitCode === 0 ? '[SMOKE PASS] mock 活体验证全部通过' : '[SMOKE FAIL] 存在失败项')
  } catch (e) {
    console.error(`[SMOKE FAIL] 未捕获异常: ${e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300)}`)
  } finally {
    // 树杀 + 夹具清理（finally 必达，不依赖 exit 路径；Windows 句柄延迟用重试）
    if (electron !== null && electron.pid !== undefined) killTree(electron.pid)
    if (fixtureDir !== null) {
      try {
        rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch {
        // TEMP 目录兜底，不阻塞结果
      }
    }
  }
  process.exit(exitCode)
}

main().catch((e) => {
  console.error(`[SMOKE FAIL] 启动失败: ${String(e).slice(0, 300)}`)
  process.exit(1)
})
