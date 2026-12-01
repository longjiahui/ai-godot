/**
 * gateway 配置：全部来自环境变量 + 仓库结构推导（SSOT：本文件是唯一读取点）。
 * 空串视为未设置（与壳的 env 约定一致）；fail-fast：非法值启动即抛。
 */

import path from 'node:path'
import { ErrorCode, GatewayError } from './errors'

export interface GatewayConfig {
  /** 仓库根目录 */
  repoRoot: string
  /** stock Godot 二进制绝对路径 */
  godotExe: string
  /** vendored godot-ai 插件目录（addons/godot_ai，project_create 复制源） */
  vendorPluginDir: string
  /** 项目模板目录 */
  templatesDir: string
  /** SQLite 数据库文件路径 */
  dbPath: string
  /** 新建项目的默认根目录 */
  projectsRoot: string
  /** HTTP 面（gateway 工具面 + /godot-ai/status）：必须等于插件 EditorSetting godot_ai/http_port */
  godotAiHttpPort: number
  /** WS listener 端口（插件拨入）：必须等于插件 EditorSetting godot_ai/ws_port */
  godotAiWsPort: number
  /** HTTP 面凭证；null = HTTP 面整体 fail-closed（/godot-ai/status 与 /health 除外） */
  httpToken: string | null
  /** 日志等级 */
  logLevel: 'debug' | 'info' | 'warn' | 'error'
}

function env(name: string): string | undefined {
  const v = process.env[name]
  return v !== undefined && v.trim() !== '' ? v : undefined
}

export function localAppData(): string {
  const lad = env('LOCALAPPDATA')
  if (!lad) throw new GatewayError(ErrorCode.BadRequest, 'LOCALAPPDATA 未设置，无法定位数据目录')
  return lad
}

/** apps/gateway/src → 仓库根（import.meta.dir 由入口传入，保持纯函数可测）。 */
export function resolveRepoRoot(fromSrcDir: string): string {
  return path.resolve(fromSrcDir, '..', '..', '..')
}

export function loadConfig(srcDir: string = import.meta.dir, envSource: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const repoRoot = resolveRepoRoot(srcDir)
  const lad = envSource['LOCALAPPDATA']?.trim() || undefined
  if (!lad) throw new GatewayError(ErrorCode.BadRequest, 'LOCALAPPDATA 未设置，无法定位数据目录')
  const anfoDir = path.join(lad, 'anfogame')

  const logLevelRaw = envSource['ANFOGAME_LOG_LEVEL']?.trim()
  // fail-fast：显式配置非法值启动即抛，不静默回退默认
  if (logLevelRaw !== undefined && logLevelRaw !== '' && logLevelRaw !== 'debug' && logLevelRaw !== 'info' && logLevelRaw !== 'warn' && logLevelRaw !== 'error') {
    throw new GatewayError(ErrorCode.BadRequest, `ANFOGAME_LOG_LEVEL 非法: ${logLevelRaw}（须为 debug|info|warn|error）`)
  }
  const logLevel: GatewayConfig['logLevel'] = logLevelRaw === 'debug' || logLevelRaw === 'warn' || logLevelRaw === 'error' ? logLevelRaw : 'info'

  return {
    repoRoot,
    godotExe: envSource['ANFOGAME_GODOT_EXE']?.trim() || path.join(repoRoot, 'tools', 'godot', 'Godot_v4.7.2-stable_win64.exe'),
    vendorPluginDir: envSource['ANFOGAME_VENDOR_PLUGIN_DIR']?.trim() || path.join(repoRoot, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai'),
    templatesDir: envSource['ANFOGAME_TEMPLATES_DIR']?.trim() || path.join(repoRoot, 'templates'),
    dbPath: envSource['ANFOGAME_GATEWAY_DB']?.trim() || path.join(anfoDir, 'gateway.db'),
    projectsRoot: envSource['ANFOGAME_PROJECTS_ROOT']?.trim() || path.join(anfoDir, 'projects'),
    // 默认与 vendored 插件 EditorSettings 缺省一致（8000/9500）；两侧需一致改动
    godotAiHttpPort: intEnv2(envSource, 'ANFOGAME_GODOTAI_HTTP_PORT', 8000),
    godotAiWsPort: intEnv2(envSource, 'ANFOGAME_GODOTAI_WS_PORT', 9500),
    httpToken: envSource['ANFOGAME_GATEWAY_TOKEN']?.trim() || null,
    logLevel
  }
}

function intEnv2(envSource: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = envSource[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    throw new GatewayError(ErrorCode.BadRequest, `${name} 必须是 1-65535 的整数，得到: ${raw}`)
  }
  return n
}
