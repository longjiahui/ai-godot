/**
 * 场景预览活体冒烟（Node 直跑，零依赖：CDP 驱动真实 Electron + 真实 Godot）。
 * 链路：launcher（清单先清洗 → 预种 → 显式 reload → 行渲染）→ 启动项目（workspace 窗）→
 * fs:tree 真实树渲染 → fs watch 增/删探针实时刷新 → 非法 scenePath 走真实 IPC 快速失败
 * （E_GODOT_BAD_SCENE）→ 场景卡 Play 直跑 scenes/main.tscn 收编进预览区（embedded、无降级文案）→
 * Stop 回树列 → 头部整项目运行（原 GamePreview 入口承接）→ Stop。
 *
 * 生命周期自治：spawn Electron（stdio inherit——main 日志 godot launched/embedded/exited
 * 与 fs watch created 直接进输出作验收证据）→ taskkill 按 PID 树杀（R6）；
 * 夹具目录在 TEMP 跑完必清理（finally 兜底，不依赖 process.exit 路径）；
 * launcher 清单 localStorage 先清洗（剥历史冒烟残留）后还原（不污染真实清单）。
 * 运行：node scripts/scene-preview-smoke.mjs（先 pnpm --filter @anfogame/shell build）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { connectPage, createReporter, fixtureProject, killTree, pickCdpPort, seedLauncherPaths, shellDir, waitForCdpPage } from './smoke-lib.mjs'

const { report, results } = createReporter()

let electron = null

async function main() {
  let exitCode = 1
  const CDP_PORT = await pickCdpPort((m) => {
    throw new Error(m)
  })
  const CDP_HTTP = `http://127.0.0.1:${String(CDP_PORT)}`
  const fixture = fixtureProject('scene-preview')
  // 第二个场景文件（多场景选择面）；探针文件初始不存在（由 watch 测试动态增删）
  mkdirSync(`${fixture.dir}/scenes`, { recursive: true })
  writeFileSync(`${fixture.dir}/scenes/second.tscn`, '[gd_scene format=3]\n\n[node name="Second" type="Node2D"]\n', 'utf-8')

  console.log(`=== 场景预览活体冒烟：启动 Electron（CDP ${String(CDP_PORT)}）夹具=${fixture.dir} ===`)
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: { ...process.env, ANFOGAME_CHAT_MODE: 'mock', ANFOGAME_CDP_PORT: String(CDP_PORT) },
    stdio: 'inherit',
    shell: true
  })
  console.log(`electron pid: ${String(electron.pid)}`)

  try {
    // 0. launcher 就绪 → 清洗并备份清单（剥历史冒烟残留）→ 预种 → 显式 reload → 行出现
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
    report('manager 页：夹具项目发现（localStorage + project.json）', true)

    // 1. 启动项目 → workspace 窗（projectId 绑定）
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
    report('启动项目（manager → workspace 窗）', true)

    // 2. fs:tree 真实树渲染：真实条目可见、点开头条目被过滤
    await waitFor('文件树渲染真实条目（main.tscn）', `document.body.innerText.includes('main.tscn')`, 20000)
    const dotVisible = await evaluate(`document.body.innerText.includes('.anfogame')`)
    report('fs:tree 真实文件树（点开头条目被过滤）', dotVisible === false)
    report(
      'fs:tree 含 second.tscn（多场景可选）',
      (await evaluate(`document.body.innerText.includes('second.tscn')`)) === true
    )

    // 3. fs watch：脚本直写文件系统 → main 合并去抖推送 → 树实时增/删
    writeFileSync(`${fixture.dir}/scenes/probe.tscn`, '[gd_scene format=3]\n', 'utf-8')
    await waitFor('fs watch：探针文件实时出现', `document.body.innerText.includes('probe.tscn')`, 8000)
    report('fs watch 增量实时刷新', true)
    rmSync(`${fixture.dir}/scenes/probe.tscn`)
    await waitFor('fs watch：探针删除实时消失', `!document.body.innerText.includes('probe.tscn')`, 8000)
    report('fs watch 删除实时刷新', true)

    // 4. 非法 scenePath：真实 IPC 快速失败（normalizeSceneArg 前置拒绝，不 spawn Godot）
    const badCode = await evaluate(`window.shell.embed({ scenePath: '../evil.tscn' }).then((r) => r.c)`)
    report('normalizeSceneArg 拒绝越界路径（E_GODOT_BAD_SCENE）', badCode === 'E_GODOT_BAD_SCENE', String(badCode))
    report(
      '非法场景不改变播放态（仍 idle）',
      (await evaluate(`document.querySelector('[data-testid="preview-play"]') !== null`)) === true
    )

    // 5. 场景预览：点选 main.tscn → 场景卡 Play → 收编 embedded（无降级）→ Stop 回树列
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('[role="button"]')].find((r) => r.textContent.includes('main.tscn'))
      if (row === undefined) return false
      row.click()
      return true
    })()`)
    await waitFor('场景卡 Play 出现', `document.querySelector('[data-testid="scene-play"]') !== null`, 5000)
    await evaluate(`document.querySelector('[data-testid="scene-play"]').click()`)
    await waitFor('播放态进入（Stop 按钮出现）', `document.querySelector('[data-testid="preview-stop"]') !== null`, 10000)
    await waitFor(
      '场景收编完成（无 launching / floating 文案）',
      `(() => {
        const t = document.body.innerText
        return !t.includes('正在启动实机') && !t.includes('降级浮动')
      })()`,
      20000
    )
    report('场景直跑收编 embedded（无 floating 降级）', true)
    await evaluate(`document.querySelector('[data-testid="preview-stop"]').click()`)
    await waitFor(
      'Stop 后树列恢复（场景行可见）',
      `(() => {
        const row = [...document.querySelectorAll('[role="button"]')].find((r) => r.textContent.includes('main.tscn'))
        return row !== undefined
      })()`,
      10000
    )
    report('场景预览 Stop 回落、树列恢复', true)

    // 6. 头部整项目运行（原 GamePreview 入口承接）→ Stop
    await evaluate(`document.querySelector('[data-testid="preview-play"]').click()`)
    await waitFor('整项目播放态进入', `document.querySelector('[data-testid="preview-stop"]') !== null`, 10000)
    await waitFor(
      '整项目收编完成（无降级文案）',
      `(() => {
        const t = document.body.innerText
        return !t.includes('正在启动实机') && !t.includes('降级浮动')
      })()`,
      20000
    )
    report('整项目运行承接入口收编 embedded', true)
    await evaluate(`document.querySelector('[data-testid="preview-stop"]').click()`)
    await waitFor('整项目 Stop 回落 idle', `document.querySelector('[data-testid="preview-play"]') !== null`, 10000)
    report('整项目 Stop 回落 idle', true)

    // 7. 清单还原（清洗后的真实列表，不含冒烟夹具）
    await evaluate(`localStorage.setItem('anfogame.project-paths', ${JSON.stringify(savedListJson)})`)

    exitCode = results.every((r) => r.pass) ? 0 : 1
    console.log(exitCode === 0 ? '[SMOKE PASS] 场景预览活体验证全部通过' : '[SMOKE FAIL] 存在失败项')
  } catch (e) {
    console.error(`[SMOKE FAIL] 未捕获异常: ${e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300)}`)
  } finally {
    // 树杀 + 夹具清理（finally 必达，不依赖 exit 路径；Windows 句柄延迟用重试）
    if (electron !== null && electron.pid !== undefined) killTree(electron.pid)
    try {
      rmSync(fixture.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      // TEMP 目录兜底，不阻塞结果
    }
  }
  process.exit(exitCode)
}

main().catch((e) => {
  console.error(`[SMOKE FAIL] 启动失败: ${String(e).slice(0, 300)}`)
  process.exit(1)
})
