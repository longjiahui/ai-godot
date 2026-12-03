/**
 * sand3d runner 执行层：环境解析（venv 解释器 + runner.py 就绪检查，fail-fast）、
 * 命令装配、结果标记解析（trust boundary 解包，unknown 全量收窄）、结构化错误映射。
 * 进程语义（超时树杀 / TailBuffer / 宽限期收敛）复用 exec/bounded（R6 同款）。
 * runner.py 侧契约与本项目类型以 `SAND3D_RESULT:` 单行 JSON 标记耦合，测试锁定。
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import { ErrorCode, GatewayError } from '../errors'
import { runBounded } from '../exec/bounded'

const RESULT_MARKER = 'SAND3D_RESULT:'

export interface Sand3dRunnerRequest {
  /** 程序绝对路径（工具层已完成监禁校验） */
  programPath: string
  name: string
  /** 导出目录绝对路径（已监禁） */
  outDir: string
  formats: string[]
  render: boolean
  /** 预览 PNG 绝对路径（render=on 时必填） */
  previewPath: string
}

export interface Sand3dExportFile {
  format: string
  path: string
  bytes: number
}

export interface Sand3dPreview {
  path: string
  renderer: string
}

export interface Sand3dRunnerResult {
  name: string
  exports: Sand3dExportFile[]
  preview: Sand3dPreview | null
  durationMs: number
}

export interface Sand3dEnv {
  pythonExe: string
  runnerScript: string
}

/** 就绪检查（fail-fast）：缺 venv 解释器或 runner.py 即 E_SAND3D_ENV_MISSING，带 setup 指引。 */
export function resolveSand3dEnv(cfg: GatewayConfig): Sand3dEnv {
  const pythonExe = path.join(
    cfg.sand3dEnvDir,
    '.venv',
    process.platform === 'win32' ? path.join('Scripts', 'python.exe') : path.join('bin', 'python')
  )
  const runnerScript = path.join(cfg.sand3dEnvDir, 'runner.py')
  if (!existsSync(pythonExe) || !existsSync(runnerScript)) {
    const missing = existsSync(pythonExe) ? 'runner.py' : '.venv 解释器'
    throw new GatewayError(
      ErrorCode.Sand3dEnvMissing,
      `sand3d 运行环境未就绪（缺 ${missing}）。先执行 pnpm sand3d:setup 安装（uv + Python 3.13 + sand3d/bpy wheel；需网络）。`
    )
  }
  return { pythonExe, runnerScript }
}

export type RunnerPayload =
  | { ok: true; name: string; exports: Sand3dExportFile[]; preview: Sand3dPreview | null }
  | { ok: false; error: string; tracebackTail: string }

/** unknown → RunnerPayload 收窄；形状不符返回 null（调用方按「无有效结果」处理）。 */
export function parseRunnerResult(payload: unknown): RunnerPayload | null {
  if (payload === null || typeof payload !== 'object') return null
  const p = payload as Record<string, unknown>
  if (typeof p['ok'] !== 'boolean') return null
  if (p['ok'] === false) {
    const error = p['error']
    if (typeof error !== 'string') return null
    return { ok: false, error, tracebackTail: typeof p['tracebackTail'] === 'string' ? p['tracebackTail'] : '' }
  }
  const name = p['name']
  const rawExports = p['exports']
  const rawPreview = p['preview']
  if (typeof name !== 'string' || !Array.isArray(rawExports)) return null
  const exports: Sand3dExportFile[] = []
  for (const item of rawExports) {
    if (item === null || typeof item !== 'object') return null
    const e = item as Record<string, unknown>
    if (typeof e['format'] !== 'string' || typeof e['path'] !== 'string' || typeof e['bytes'] !== 'number') return null
    exports.push({ format: e['format'], path: e['path'], bytes: e['bytes'] })
  }
  let preview: Sand3dPreview | null = null
  if (rawPreview !== null) {
    if (typeof rawPreview !== 'object') return null
    const v = rawPreview as Record<string, unknown>
    if (typeof v['path'] !== 'string' || typeof v['renderer'] !== 'string') return null
    preview = { path: v['path'], renderer: v['renderer'] }
  }
  return { ok: true, name, exports, preview }
}

/** 有界执行 runner 并解析结果标记（stdout 尾部向前找首个 SAND3D_RESULT: 行）。 */
export async function runSand3dRunner(cfg: GatewayConfig, req: Sand3dRunnerRequest): Promise<Sand3dRunnerResult> {
  const { pythonExe, runnerScript } = resolveSand3dEnv(cfg)
  const args = [
    runnerScript,
    '--program',
    req.programPath,
    '--name',
    req.name,
    '--dir',
    req.outDir,
    '--formats',
    req.formats.join(','),
    '--render',
    req.render ? 'on' : 'off',
    ...(req.render ? ['--preview', req.previewPath] : [])
  ]
  const res = await runBounded(pythonExe, args, {
    cwd: cfg.sand3dEnvDir,
    timeoutMs: cfg.sand3dTimeoutMs,
    label: 'sand3d runner'
  })

  let payload: unknown
  let found = false
  const lines = res.stdout.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim()
    if (line === undefined) continue
    if (line.startsWith(RESULT_MARKER)) {
      found = true
      try {
        payload = JSON.parse(line.slice(RESULT_MARKER.length))
      } catch {
        payload = null
      }
      break
    }
  }
  const result = found ? parseRunnerResult(payload) : null
  if (result === null) {
    throw new GatewayError(ErrorCode.Sand3dProgramFailed, 'sand3d runner 未返回有效结果（程序可能未走到出口即崩溃）', {
      exitCode: res.code,
      stdoutTail: res.stdout.slice(-2000),
      stderrTail: res.stderr.slice(-2000)
    })
  }
  if (!result.ok) {
    throw new GatewayError(ErrorCode.Sand3dProgramFailed, result.error, { tracebackTail: result.tracebackTail })
  }
  return { ...result, durationMs: res.durationMs }
}
