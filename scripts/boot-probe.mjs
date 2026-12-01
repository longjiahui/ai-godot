/**
 * 启动活体探针（M3 挂死排查工具）：AUTO_EMBED=1（自动收编 demo）+ agent 模式
 * （ProjectPanel 挂载即触发 gateway sidecar ensure）——复现 M2 记录的「mock/渲染与
 * 自动收编并发时主进程挂死」场景，观测：主进程 Responding、CDP 可达性、日志尾迹。
 *
 * 运行：node scripts/boot-probe.mjs（先 pnpm --filter @anfogame/shell build）
 * 输出：每 2s 采样一轮，45s 后收尾（同步树杀）。退出码 0=全程响应 / 1=观测到挂死。
 */

import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const shellDir = fileURLToPath(new URL('../apps/shell/', import.meta.url))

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
const PROBE_MS = 45_000

let electron = null
const logs = []
let hung = false

function killTree() {
  if (electron !== null && electron.pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(electron.pid), '/T', '/F'], { stdio: 'ignore', shell: true })
  }
}

function fail(msg) {
  console.error(`[PROBE FAIL] ${msg}`)
  console.error(`--- main 进程日志尾迹（最后 40 行）---`)
  console.error(logs.slice(-40).join('\n'))
  killTree()
  process.exit(1)
}

try {
  console.log(`=== 启动探针（CDP ${String(CDP_PORT)}，观测 ${String(PROBE_MS / 1000)}s） ===`)
  electron = spawn('npx electron .', {
    cwd: shellDir,
    env: {
      ...process.env,
      ANFOGAME_CDP_PORT: String(CDP_PORT)
      // 注意：不设 ANFOGAME_AUTO_EMBED=0 —— 自动收编开启（复现挂死场景）
      // 不设 ANFOGAME_CHAT_MODE —— agent 模式（renderer ProjectPanel 触发 gateway ensure）
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true
  })
  const pipe = (stream, kind) => {
    stream.on('data', (chunk) => {
      for (const line of chunk.toString('utf-8').split('\n')) {
        const t = line.trim()
        if (t !== '') logs.push(`[${kind}] ${t}`)
      }
    })
  }
  pipe(electron.stdout, 'out')
  pipe(electron.stderr, 'err')

  const electronPid = electron.pid
  let sawCdp = false

  const sampleLoop = (async () => {
    const deadline = Date.now() + PROBE_MS
    while (Date.now() < deadline) {
      await sleep(2000)
      // 1) Windows Responding 采样（主进程窗口是否无响应）
      const probe = spawnSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `Get-Process -Id ${String(electronPid)} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Responding`
        ],
        { encoding: 'utf-8', timeout: 8000 }
      )
      const responding = String(probe.stdout ?? '').trim()
      // electron.pid 是 cmd.exe（shell:true）——查真实 electron 主进程（同树内标题为 anfogame 的窗口进程）
      const treeProbe = spawnSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id, Responding, MainWindowTitle | ConvertTo-Json -Compress`
        ],
        { encoding: 'utf-8', timeout: 8000 }
      )
      console.log(`[sample ${String(Math.round((Date.now() - (deadline - PROBE_MS)) / 1000))}s] cmd.responding=${responding || '(gone)'} | windows=${String(treeProbe.stdout ?? '').trim() || '(none)'}`)
      // 2) CDP 可达性（renderer 活着则 CDP 应可达——开了 CDP 端口）
      if (!sawCdp) {
        try {
          const res = await fetch(`${CDP_HTTP}/json/list`, { signal: AbortSignal.timeout(1500) })
          const targets = (await res.json()).filter((t) => t.type === 'page')
          if (targets.length > 0) {
            sawCdp = true
            console.log(`[sample] CDP 可达，page targets=${String(targets.length)}`)
          }
        } catch {
          /* 未就绪 */
        }
      }
      // 挂死判定：electron 窗口进程 Responding=False 连续出现
      if (String(treeProbe.stdout ?? '').includes('"Responding":false')) hung = true
    }
  })()

  await sampleLoop

  console.log(`--- 收尾：sawCdp=${String(sawCdp)} hung=${String(hung)} ---`)
  console.log(`--- main 进程日志尾迹（最后 30 行）---`)
  console.log(logs.slice(-30).join('\n'))
  killTree()
  if (hung) fail('观测到 electron 窗口 Responding=False')
  if (!sawCdp) fail('CDP 全程不可达（renderer 未起来或主进程早期挂死）')
  console.log('[PROBE PASS] 全程响应，CDP 可达，未观测到挂死')
  process.exit(0)
} catch (e) {
  fail(`未捕获异常: ${String(e).slice(0, 300)}`)
}
