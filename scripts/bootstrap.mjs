/**
 * AnfoGame 一键初始化（幂等，可重复执行）：
 *   1. 初始化 vendored godot-ai 插件（git submodule）
 *   2. 安装 workspace 依赖（pnpm install）
 *   3. 补齐 electron 二进制（electron 无 postinstall，electron-vite 只认 path.txt）
 *   4. 下载 Godot 4.7.2 标准版到 tools/godot（已存在则跳过）
 *
 * 用法：pnpm bootstrap [--force] [--skip-install]
 *   --force         重新下载 Godot（即使本地已存在）
 *   --skip-install  跳过 pnpm install
 *
 * 下载源与校验和固定在 Godot 4.7.2-stable 官方 release；校验失败即非零退出，
 * 不留下「看起来装好了但实际不可用」的环境。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const godotDir = path.join(repo, 'tools', 'godot')
const shellDir = path.join(repo, 'apps', 'shell')
const electronDir = path.join(shellDir, 'node_modules', 'electron')

const GODOT_VERSION = '4.7.2-stable'
const GODOT_EXE = `Godot_v${GODOT_VERSION}_win64.exe`
const GODOT_CONSOLE_EXE = `Godot_v${GODOT_VERSION}_win64_console.exe`
const GODOT_ZIP = `${GODOT_EXE}.zip`
const GODOT_URL = `https://github.com/godotengine/godot/releases/download/${GODOT_VERSION}/${GODOT_ZIP}`
const GODOT_ZIP_SHA256 = '731980f9608d61333e5baf54a2ef17210acc7a538446c0cb9969f002aca1e953'

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000

const argv = process.argv.slice(2)
const knownArgs = new Set(['--help', '-h', '--force', '--skip-install'])
const unknownArgs = argv.filter((arg) => !knownArgs.has(arg))
const force = argv.includes('--force')
const skipInstall = argv.includes('--skip-install')
const showHelp = argv.includes('--help') || argv.includes('-h')

function log(message) {
  console.log(`[bootstrap] ${message}`)
}

function fail(message) {
  throw new Error(message)
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options })
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      fail(`找不到命令 ${cmd}，请确认已安装并加入 PATH`)
    }
    fail(`${cmd} 启动失败：${result.error.message}`)
  }
  if (result.status !== 0) {
    fail(`${cmd} ${args.join(' ')} 执行失败（退出码 ${String(result.status)}）`)
  }
}

function assertRepoRoot() {
  const pkgPath = path.join(repo, 'package.json')
  if (!existsSync(pkgPath)) fail(`未找到 ${pkgPath}，请从仓库根目录运行`)
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (pkg.name !== 'anfogame') fail(`当前目录不是 AnfoGame 仓库：${repo}`)
}

/** 版本事实源 = 壳的 GODOT_VERSION；升级 Godot 时同步更新本脚本的下载地址与 SHA-256。 */
function assertGodotVersionMatchesShell() {
  const launcherPath = path.join(repo, 'apps', 'shell', 'src', 'main', 'godot', 'launcher.ts')
  if (!existsSync(launcherPath)) fail(`未找到 ${launcherPath}，仓库不完整`)
  const source = readFileSync(launcherPath, 'utf8')
  const match = source.match(/GODOT_VERSION = '([^']+)'/)
  if (match === null) fail('无法从 apps/shell/src/main/godot/launcher.ts 解析 GODOT_VERSION')
  if (match[1] !== GODOT_VERSION) {
    fail(
      `Godot 版本不一致：bootstrap ${GODOT_VERSION} / 壳 ${match[1]}。` +
        '升级 Godot 时请同步更新 scripts/bootstrap.mjs 的下载地址与 SHA-256'
    )
  }
}

function ensureSubmodule() {
  const marker = path.join(repo, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai', 'plugin.cfg')
  if (!existsSync(path.join(repo, '.git'))) {
    fail('未找到 .git。请用 git clone 获取仓库（不要直接下载 ZIP），再运行 pnpm bootstrap')
  }
  log('同步 godot-ai 插件（git submodule）…')
  run('git', ['submodule', 'update', '--init', '--', 'vendor/godot-ai'], { cwd: repo })
  if (!existsSync(marker)) {
    fail('submodule 更新后仍缺少 godot-ai 插件文件，请检查网络或 .gitmodules 配置')
  }
}

function installDependencies() {
  if (skipInstall) {
    log('跳过依赖安装（--skip-install）')
    return
  }
  log('安装依赖（pnpm install）…')
  const execPath = process.env.npm_execpath
  if (execPath !== undefined && /\.(cjs|mjs|js)$/i.test(execPath)) {
    run(process.execPath, [execPath, 'install'], { cwd: repo })
    return
  }
  run('pnpm.cmd', ['install'], { cwd: repo })
}

/** 二进制就绪的判据与 electron-vite 一致：path.txt 指向的文件真实存在 */
function electronExecutable() {
  const pathFile = path.join(electronDir, 'path.txt')
  if (!existsSync(pathFile)) return null
  const exeName = readFileSync(pathFile, 'utf8').trim()
  if (exeName === '') return null
  const exePath = path.join(electronDir, 'dist', exeName)
  return existsSync(exePath) ? exePath : null
}

/**
 * electron 45 起去掉了 postinstall（二进制改为首次 require 时懒下载），
 * 而 electron-vite 仍直读 path.txt，缺失即抛「Error: Electron uninstall」。
 * 依赖装完后在这里补齐二进制，否则 pnpm install 成功但 pnpm dev 起不来。
 */
function ensureElectron() {
  if (skipInstall) {
    log('跳过 electron 二进制检查（--skip-install）')
    return
  }
  if (!existsSync(path.join(electronDir, 'package.json'))) {
    fail(`未找到 ${electronDir}，依赖安装不完整，请重试 pnpm install`)
  }
  if (electronExecutable() !== null) {
    log('electron 二进制已就绪，跳过下载')
    return
  }

  log('安装 electron 二进制（约 250 MB）…')
  run(process.execPath, [path.join(electronDir, 'install.js')], { cwd: shellDir })
  if (electronExecutable() === null) {
    fail('electron install.js 执行后仍缺少 dist/ 或 path.txt，请检查网络后重试 pnpm bootstrap')
  }
  log('electron 二进制已就绪')
}

function findFile(rootDir, fileName) {
  const stack = [rootDir]
  let visited = 0
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      visited += 1
      if (visited > 1000) fail('解压内容异常（文件数量超出预期）')
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.name.toLowerCase() === fileName.toLowerCase()) {
        return full
      }
    }
  }
  return null
}

function escapePowerShell(value) {
  return value.replace(/'/g, "''")
}

function extractZip(zipPath, destination) {
  const tar = spawnSync('tar', ['-xf', zipPath, '-C', destination], {
    encoding: 'utf-8',
    timeout: 120_000,
  })
  if (tar.status === 0) return

  const tarError = String(tar.stderr || tar.error?.message || '').trim().slice(-500)
  if (tarError !== '') log(`tar 解压失败（${tarError}），改用 PowerShell…`)
  else log('tar 解压不可用，改用 PowerShell…')

  const script =
    `Expand-Archive -LiteralPath '${escapePowerShell(zipPath)}' ` +
    `-DestinationPath '${escapePowerShell(destination)}' -Force`
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'inherit',
    timeout: 120_000,
  })
  if (ps.error) fail(`解压失败：${ps.error.message}`)
  if (ps.status !== 0) fail(`解压失败（PowerShell 退出码 ${String(ps.status)}）`)
}

async function downloadZip(url, destination) {
  log(`下载 Godot ${GODOT_VERSION}（约 82 MB）…`)
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    headers: { 'user-agent': 'anfogame-bootstrap' },
  })
  if (!response.ok || response.body === null) {
    fail(`下载失败：HTTP ${String(response.status)} ${response.statusText}`)
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_DOWNLOAD_BYTES) {
    fail(`下载文件超过大小上限（${String(contentLength)} bytes）`)
  }

  const hash = createHash('sha256')
  let received = 0
  let nextMark = 10
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length
      if (received > MAX_DOWNLOAD_BYTES) {
        callback(new Error('下载文件超过大小上限'))
        return
      }
      hash.update(chunk)
      if (contentLength > 0) {
        const percent = Math.floor((received / contentLength) * 100)
        while (nextMark <= percent && nextMark <= 100) {
          log(`  下载中 ${String(nextMark)}%`)
          nextMark += 10
        }
      }
      callback(null, chunk)
    },
  })

  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(destination))
  log(`  下载完成 ${(received / 1024 / 1024).toFixed(1)} MB`)
  return hash.digest('hex')
}

function isGodotReady(exePath, consoleExePath) {
  try {
    return statSync(exePath).size > 1_000_000 && statSync(consoleExePath).size > 0
  } catch {
    return false
  }
}

async function ensureGodot() {
  const override = process.env.ANFOGAME_GODOT_EXE
  if (override !== undefined && override !== '') {
    if (!existsSync(override)) fail(`ANFOGAME_GODOT_EXE 指向的文件不存在：${override}`)
    log(`使用 ANFOGAME_GODOT_EXE 指定的 Godot，跳过下载：${override}`)
    return
  }

  const exePath = path.join(godotDir, GODOT_EXE)
  const consoleExePath = path.join(godotDir, GODOT_CONSOLE_EXE)
  if (!force && isGodotReady(exePath, consoleExePath)) {
    log(`Godot ${GODOT_VERSION} 已就绪，跳过下载`)
    return
  }

  mkdirSync(godotDir, { recursive: true })
  const workDir = mkdtempSync(path.join(tmpdir(), 'anfogame-godot-'))
  const zipPath = path.join(workDir, GODOT_ZIP)
  const extractDir = path.join(workDir, 'extract')
  try {
    mkdirSync(extractDir, { recursive: true })
    const actualSha256 = await downloadZip(GODOT_URL, zipPath)
    if (actualSha256 !== GODOT_ZIP_SHA256) {
      fail(`Godot 下载校验失败：期望 ${GODOT_ZIP_SHA256}，实际 ${actualSha256}。请重试`)
    }

    log('解压 Godot…')
    extractZip(zipPath, extractDir)
    const sourceExe = findFile(extractDir, GODOT_EXE)
    const sourceConsole = findFile(extractDir, GODOT_CONSOLE_EXE)
    if (sourceExe === null || sourceConsole === null) {
      fail(`下载包内容异常：缺少 ${GODOT_EXE} 或 ${GODOT_CONSOLE_EXE}`)
    }

    try {
      copyFileSync(sourceExe, exePath)
      copyFileSync(sourceConsole, consoleExePath)
    } catch (error) {
      fail(
        `写入 Godot 失败（Godot 是否正在运行？请关闭后重试）：` +
          `${error instanceof Error ? error.message : String(error)}`
      )
    }
    log(`Godot 已安装到 ${godotDir}`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

async function main() {
  if (showHelp) {
    log('用法：pnpm bootstrap [--force] [--skip-install]')
    log('  --force         重新下载 Godot（即使本地已存在）')
    log('  --skip-install  跳过 pnpm install')
    return
  }
  if (unknownArgs.length > 0) {
    fail(`未知参数：${unknownArgs.join(' ')}（可用 --force / --skip-install）`)
  }
  if (process.platform !== 'win32') {
    fail('当前一键初始化仅支持 Windows 10/11 x64')
  }

  assertRepoRoot()
  assertGodotVersionMatchesShell()
  log(`AnfoGame 初始化（Godot ${GODOT_VERSION}）`)
  ensureSubmodule()
  installDependencies()
  ensureElectron()
  await ensureGodot()

  if (skipInstall) {
    log('完成。依赖尚未安装：请先运行 pnpm install，再运行 pnpm dev 启动 AnfoGame。')
  } else {
    log('完成。运行 pnpm dev 启动 AnfoGame。')
  }
}

main().catch((error) => {
  console.error(`[bootstrap] 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
