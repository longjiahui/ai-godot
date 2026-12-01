/**
 * stock Godot 进程启动器（M0 不依赖 gateway / godot-ai）。
 * 只按显式 PID 管理进程（R6）；路径可被 env 覆盖（空串视为未设置）。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ErrorCode } from '../../shared/ipc'
import { ServiceError } from '../errors'
import { logger } from '../logger'

export const GODOT_VERSION = '4.7.2-stable'

export interface GodotPaths {
  exe: string
  demoDir: string
}

/**
 * 解析 Godot 与 demo 路径。
 * @param appRoot app.getAppPath()（dev 下为 apps/shell，仓库根 = ../..；打包形态 M0 不支持）
 */
export function resolveGodotPaths(appRoot: string, env: NodeJS.ProcessEnv = process.env): GodotPaths {
  const repoRoot = path.resolve(appRoot, '..', '..')
  return {
    exe: env.ANFOGAME_GODOT_EXE || path.join(repoRoot, 'tools', 'godot', `Godot_v${GODOT_VERSION}_win64.exe`),
    demoDir: env.ANFOGAME_DEMO_DIR || path.join(repoRoot, 'tools', 'demos', 'platformer')
  }
}

/** 解析附加命令行参数（如渲染器切换），空格分隔；空串视为未设置。 */
export function resolveExtraArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.ANFOGAME_GODOT_ARGS || '')
    .split(' ')
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface GodotLaunch {
  pid: number
  child: ChildProcess
}

const MAX_LOG_LINE = 500

function pipeLog(stream: NodeJS.ReadableStream, kind: 'stdout' | 'stderr'): void {
  stream.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8', 0, MAX_LOG_LINE * 4).trim()
    if (!text) return
    const clipped = text.length > MAX_LOG_LINE ? `${text.slice(0, MAX_LOG_LINE)}…` : text
    if (kind === 'stdout') logger.info(`[godot] ${clipped}`)
    else logger.warn(`[godot] ${clipped}`)
  })
}

export interface GodotLaunchOptions {
  /** 官方 --wid 收编：游戏进程自己把窗口 parent 到该 HWND（值为 Electron 主窗口 HWND） */
  embedParentHwnd?: number
}

/** 内部共用 spawn：目录须含 project.godot；--wid 收编参数在此统一注入。 */
function launchGodotDir(paths: GodotPaths, projectDir: string, opts: GodotLaunchOptions = {}, env: NodeJS.ProcessEnv = process.env): GodotLaunch {
  if (!existsSync(paths.exe)) {
    throw new ServiceError(ErrorCode.GodotSpawnFailed, `Godot 可执行文件不存在: ${paths.exe}`)
  }
  if (!existsSync(path.join(projectDir, 'project.godot'))) {
    throw new ServiceError(ErrorCode.GodotSpawnFailed, `项目不存在（缺 project.godot）: ${projectDir}`)
  }

  const args = ['--path', projectDir, ...resolveExtraArgs(env)]
  if (opts.embedParentHwnd !== undefined && opts.embedParentHwnd !== 0) {
    args.push('--wid', String(opts.embedParentHwnd))
  }
  const child = spawn(paths.exe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false, // 收编依赖真实可见窗口
    detached: false
  })

  const pid = child.pid
  if (pid === undefined) {
    throw new ServiceError(ErrorCode.GodotSpawnFailed, 'spawn 未返回 pid')
  }

  child.on('error', (e) => logger.error('godot spawn error', String(e)))
  if (child.stdout) pipeLog(child.stdout, 'stdout')
  if (child.stderr) pipeLog(child.stderr, 'stderr')

  logger.info('godot launched', { pid, exe: paths.exe, dir: projectDir })
  return { pid, child }
}

/** 启动官方 demo（M0 回归路径）。 */
export function launchGodotDemo(
  paths: GodotPaths,
  opts: GodotLaunchOptions = {},
  env: NodeJS.ProcessEnv = process.env
): GodotLaunch {
  return launchGodotDir(paths, paths.demoDir, opts, env)
}

/** 项目感知试玩（M3）：从 gateway 注册表解析出的项目目录启动带渲染实例。 */
export function launchGodotProject(
  paths: GodotPaths,
  projectPath: string,
  opts: GodotLaunchOptions = {},
  env: NodeJS.ProcessEnv = process.env
): GodotLaunch {
  return launchGodotDir(paths, projectPath, opts, env)
}
