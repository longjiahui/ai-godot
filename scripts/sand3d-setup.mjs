/**
 * sand3d 运行环境准备（幂等，可重复执行）：
 *   uv 解析链（ANFOGAME_SAND3D_UV → PATH）→ uv python install 3.13 → uv sync。
 * 产物：apps/gateway/sand3d/.venv（不进 git）+ uv.lock（依赖锁，进 git）。
 * bpy 5.2 wheel 约 300MB；本机需代理时先设 http_proxy/https_proxy/all_proxy。
 * 末尾冒烟 `import sand3d`；失败即非零退出（fail-fast，不留半装环境假设）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const envDir = path.join(repo, 'apps', 'gateway', 'sand3d')
const venvPython = path.join(envDir, '.venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python')

function run(cmd, args, { inherit = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd: envDir,
    encoding: 'utf-8',
    timeout: 600_000,
    ...(inherit ? { stdio: 'inherit' } : {}),
  })
  if (res.error) {
    console.error(`[sand3d:setup] ${cmd} 启动失败：${res.error.message}`)
    process.exit(1)
  }
  return res
}

function failWithHint(step, output) {
  console.error(`[sand3d:setup] ${step} 失败：`)
  console.error(String(output ?? '').slice(-2000))
  console.error('[sand3d:setup] 排查提示：uv 是否在 PATH（或设 ANFOGAME_SAND3D_UV 指向 uv 可执行文件）；')
  console.error('[sand3d:setup] 下载 bpy wheel 需网络，本机代理环境示例：')
  console.error('[sand3d:setup]   $env:http_proxy="http://127.0.0.1:10808"; $env:https_proxy="http://127.0.0.1:10808"')
  process.exit(1)
}

const uv = process.env.ANFOGAME_SAND3D_UV || 'uv'
const ver = run(uv, ['--version'])
if (ver.status !== 0) failWithHint(`uv 版本探测（${uv}）`, ver.stderr || ver.stdout)

const pyInstall = run(uv, ['python', 'install', '3.13'], { inherit: true })
if (pyInstall.status !== 0) failWithHint('uv python install 3.13', pyInstall.stderr)

// 增量同步：uv sync 自带缓存，重复执行只补差量
const sync = run(uv, ['sync'], { inherit: true })
if (sync.status !== 0) failWithHint('uv sync', sync.stderr)

if (!existsSync(venvPython)) {
  console.error(`[sand3d:setup] venv 解释器缺失：${venvPython}`)
  process.exit(1)
}

const smoke = run(venvPython, ['-c', 'import sand3d, bpy; print("sand3d", sand3d.__version__, "| bpy", bpy.app.version_string)'])
if (smoke.status !== 0) {
  console.error('[sand3d:setup] 冒烟失败（import sand3d/bpy）：')
  console.error(String(smoke.stderr ?? '').slice(-2000))
  process.exit(1)
}
console.log(`[sand3d:setup] 就绪：${String(smoke.stdout).trim()}`)
