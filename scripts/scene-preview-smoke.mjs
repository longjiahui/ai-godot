/**
 * 场景预览活体冒烟（Node 直跑，零依赖：CDP 驱动真实 Electron + 真实 Godot）。
 * 链路：launcher（清单先清洗 → 预种 → 显式 reload → 行渲染）→ 启动项目（workspace 窗）→
 * fs:tree 派生场景清单（Select 选项：真实场景可见、点开头条目被过滤）→ fs watch 增/删探针实时刷新
 * → 非法 scenePath 走真实 IPC 快速失败（E_GODOT_BAD_SCENE）→ 选中场景 Play 直跑 scenes/main.tscn
 * 收编进预览区（embedded、无降级文案）→ Stop → 回落整项目运行 → Stop。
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

    /* Select 交互助手：reka Select 触发器靠 pointerdown 打开（click 不开），选项靠虚拟 click 选中；
       选项仅在展开时渲染，故所有断言走 ensureOptions（未展开则先展开再断言） */
    const ensureOptions = async () => {
      await waitFor(
        '场景选项渲染',
        `(() => {
          if (document.querySelectorAll('[role="option"]').length > 0) return true
          const t = document.querySelector('[data-testid="scene-select"]')
          if (t === null) return false
          t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse' }))
          return false
        })()`,
        10000
      )
    }
    const optionTexts = async () =>
      evaluate(`JSON.stringify([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim()))`)
    const pickOption = async (needle) =>
      evaluate(`(() => {
        const opt = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes(${JSON.stringify(needle)}))
        if (opt === undefined) return false
        opt.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return true
      })()`)

    // 2. 场景清单（fs:tree 派生）：选项含真实场景、点开头条目被过滤、下拉定位正常
    await waitFor('场景选择器就位', `document.querySelector('[data-testid="scene-select"]') !== null`, 20000)
    await ensureOptions()
    let opts = JSON.parse(await optionTexts())
    report('fs:tree 场景清单（真实场景可见）', opts.some((t) => t.includes('scenes/main.tscn')), opts.join(' | '))
    report('fs:tree 场景清单含第二场景（多场景可选）', opts.some((t) => t.includes('scenes/second.tscn')))
    report('fs:tree 点开头条目被过滤', opts.every((t) => !t.includes('.anfogame')))
    // item-aligned 定位回归：触发器缺 SelectValue（valueElement 未注册）时下拉会落在视口左下角，表现为「点了没反应」
    const geom = JSON.parse(
      await evaluate(`(() => {
        const t = document.querySelector('[data-testid="scene-select"]').getBoundingClientRect()
        const lb = document.querySelector('[role="listbox"]').getBoundingClientRect()
        return JSON.stringify({ dx: Math.round(Math.abs(lb.x - t.x)), dy: Math.round(Math.abs(lb.y - t.y)), w: Math.round(lb.width), h: Math.round(lb.height) })
      })()`)
    )
    report('下拉定位在触发器附近（SelectValue 参照在位）', geom.dx < 320 && geom.dy < 260 && geom.w > 0 && geom.h > 0, JSON.stringify(geom))

    // 3. fs watch：脚本直写文件系统 → main 合并去抖推送 → 清单实时增/删
    writeFileSync(`${fixture.dir}/scenes/probe.tscn`, '[gd_scene format=3]\n', 'utf-8')
    await waitFor(
      'fs watch：探针场景实时出现',
      `(() => {
        const opts = [...document.querySelectorAll('[role="option"]')]
        if (opts.length === 0) {
          const t = document.querySelector('[data-testid="scene-select"]')
          if (t !== null) t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse' }))
          return false
        }
        return opts.some((o) => o.textContent.includes('scenes/probe.tscn'))
      })()`,
      8000
    )
    report('fs watch 增量实时刷新', true)
    rmSync(`${fixture.dir}/scenes/probe.tscn`)
    await waitFor(
      'fs watch：探针删除实时消失',
      `(() => {
        const opts = [...document.querySelectorAll('[role="option"]')]
        if (opts.length === 0) {
          const t = document.querySelector('[data-testid="scene-select"]')
          if (t !== null) t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse' }))
          return false
        }
        return !opts.some((o) => o.textContent.includes('scenes/probe.tscn'))
      })()`,
      8000
    )
    report('fs watch 删除实时刷新', true)

    // 4. 非法 scenePath：真实 IPC 快速失败（normalizeSceneArg 前置拒绝，不 spawn Godot）
    const badCode = await evaluate(`window.shell.embed({ scenePath: '../evil.tscn' }).then((r) => r.c)`)
    report('normalizeSceneArg 拒绝越界路径（E_GODOT_BAD_SCENE）', badCode === 'E_GODOT_BAD_SCENE', String(badCode))
    report(
      '非法场景不改变播放态（仍 idle）',
      (await evaluate(`document.querySelector('[data-testid="preview-play"]') !== null`)) === true
    )

    // 5. 选中场景 → Play → 直跑该场景并收编（embedded、无降级）→ Stop
    await ensureOptions()
    report('选中场景 scenes/main.tscn', (await pickOption('scenes/main.tscn')) === true)
    await waitFor(
      '触发器回显选中场景',
      `document.querySelector('[data-testid="scene-select"]').textContent.includes('scenes/main.tscn')`,
      5000
    )
    await evaluate(`document.querySelector('[data-testid="preview-play"]').click()`)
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
    await waitFor('Stop 回落 idle', `document.querySelector('[data-testid="preview-play"]') !== null`, 10000)
    report('场景预览 Stop 回落 idle', true)

    // 6. 整项目运行（场景选择切回「整项目」）→ Play → 收编 → Stop
    await ensureOptions()
    report('切回整项目', (await pickOption('整项目')) === true)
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
    report('整项目运行收编 embedded', true)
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
