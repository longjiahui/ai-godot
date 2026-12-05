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
  /** vendored godot-ai 插件目录（addons/godot_ai，项目创建/登记注入源） */
  vendorPluginDir: string
  /** vendored godot-ai 上游文档目录（editor_docs 按需读原位；与 vendored 插件同源同版本） */
  vendorDocsDir: string
  /** 项目模板目录 */
  templatesDir: string
  /** SQLite 数据库文件路径（项目配套数据；壳侧注入 <项目>/.anfogame/gateway.db） */
  dbPath: string
  /** HTTP 面（gateway 工具面 + /godot-ai/status）：必须等于插件 EditorSetting godot_ai/http_port */
  godotAiHttpPort: number
  /** WS listener 端口（插件拨入）：必须等于插件 EditorSetting godot_ai/ws_port */
  godotAiWsPort: number
  /** HTTP 面凭证；null = HTTP 面整体 fail-closed（/godot-ai/status 与 /health 除外） */
  httpToken: string | null
  /**
   * MCP 协议面（/mcp）鉴权模式：
   * - required = 必须带 Bearer（无凭证/错凭证 401）
   * - optional = 未带凭证放行（带头仍校验，错凭证仍 401）
   * 缺省 = optional（默认免鉴权；仅 /mcp 面，其余 HTTP 面恒 fail-closed）。
   * 壳侧同名 env 注入解析后的值（project.json 显式值 > env > 内置默认），见 apps/shell/src/main/mcp-auth.ts。
   */
  mcpAuth: 'required' | 'optional'
  /** 日志等级 */
  logLevel: 'debug' | 'info' | 'warn' | 'error'
  /** sand3d uv 环境目录（含 pyproject.toml/.venv/runner.py；setup 产物） */
  sand3dEnvDir: string
  /** sand3d runner 执行超时（ms） */
  sand3dTimeoutMs: number
  /** boot 绑定项目 id（壳启动配套时注入；gateway 单项目实例，外部 MCP 同语义） */
  activeProjectId: string
  /** boot 绑定项目绝对路径（含 project.godot；启动时校验） */
  activeProjectPath: string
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
  const logLevelRaw = envSource['ANFOGAME_LOG_LEVEL']?.trim()
  // fail-fast：显式配置非法值启动即抛，不静默回退默认
  if (logLevelRaw !== undefined && logLevelRaw !== '' && logLevelRaw !== 'debug' && logLevelRaw !== 'info' && logLevelRaw !== 'warn' && logLevelRaw !== 'error') {
    throw new GatewayError(ErrorCode.BadRequest, `ANFOGAME_LOG_LEVEL 非法: ${logLevelRaw}（须为 debug|info|warn|error）`)
  }
  const logLevel: GatewayConfig['logLevel'] = logLevelRaw === 'debug' || logLevelRaw === 'warn' || logLevelRaw === 'error' ? logLevelRaw : 'info'

  // boot 绑定项目（必填 fail-fast）：gateway 是项目配套，无项目即无启动语义
  const activeProjectId = envSource['ANFOGAME_ACTIVE_PROJECT_ID']?.trim() || ''
  const activeProjectPath = envSource['ANFOGAME_ACTIVE_PROJECT_PATH']?.trim() || ''
  if (activeProjectId === '' || activeProjectPath === '') {
    throw new GatewayError(
      ErrorCode.BadRequest,
      '配套启动缺项目绑定：需要 ANFOGAME_ACTIVE_PROJECT_ID 与 ANFOGAME_ACTIVE_PROJECT_PATH（壳 launch 时注入）'
    )
  }

  return {
    repoRoot,
    godotExe: envSource['ANFOGAME_GODOT_EXE']?.trim() || path.join(repoRoot, 'tools', 'godot', 'Godot_v4.7.2-stable_win64.exe'),
    vendorPluginDir: envSource['ANFOGAME_VENDOR_PLUGIN_DIR']?.trim() || path.join(repoRoot, 'vendor', 'godot-ai', 'plugin', 'addons', 'godot_ai'),
    vendorDocsDir: envSource['ANFOGAME_VENDOR_DOCS_DIR']?.trim() || path.join(repoRoot, 'vendor', 'godot-ai', 'docs'),
    templatesDir: envSource['ANFOGAME_TEMPLATES_DIR']?.trim() || path.join(repoRoot, 'templates'),
    dbPath: envSource['ANFOGAME_GATEWAY_DB']?.trim() || path.join(activeProjectPath, '.anfogame', 'gateway.db'),
    // 默认与 vendored 插件 EditorSettings 缺省一致（8000/9500）；多项目并行由壳按实例分配并经
    // 插件补丁 env（GODOT_AI_HTTP_PORT/WS_PORT）注入编辑器，两侧需一致改动
    godotAiHttpPort: intEnv2(envSource, 'ANFOGAME_GODOTAI_HTTP_PORT', 8000),
    godotAiWsPort: intEnv2(envSource, 'ANFOGAME_GODOTAI_WS_PORT', 9500),
    httpToken: envSource['ANFOGAME_GATEWAY_TOKEN']?.trim() || null,
    mcpAuth: mcpAuthMode(envSource),
    logLevel,
    sand3dEnvDir: envSource['ANFOGAME_SAND3D_ENV_DIR']?.trim() || path.join(repoRoot, 'apps', 'gateway', 'sand3d'),
    sand3dTimeoutMs: intEnvRange(envSource, 'ANFOGAME_SAND3D_TIMEOUT_MS', 120_000, 1_000, 3_600_000),
    activeProjectId,
    activeProjectPath
  }
}

function intEnv2(envSource: NodeJS.ProcessEnv, name: string, fallback: number): number {
  return intEnvRange(envSource, name, fallback, 1, 65535)
}

/**
 * MCP 面鉴权模式 env（SSOT = 本文件；壳侧同名 env 注入的是「解析后的最终值」）：
 * 未设 = optional（默认免鉴权）；非法值启动即抛（fail-fast，不静默回落）。
 */
function mcpAuthMode(envSource: NodeJS.ProcessEnv): 'required' | 'optional' {
  const raw = envSource['ANFOGAME_GATEWAY_MCP_AUTH']?.trim()
  if (raw === undefined || raw === '') return 'optional'
  if (raw === 'required' || raw === 'optional') return raw
  throw new GatewayError(ErrorCode.BadRequest, `ANFOGAME_GATEWAY_MCP_AUTH 非法: ${raw}（须为 required|optional）`)
}

/** 范围受限整数 env（端口 / 超时等共用）：fail-fast，非法值启动即抛。 */
function intEnvRange(envSource: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = envSource[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new GatewayError(ErrorCode.BadRequest, `${name} 必须是 ${min}-${max} 的整数，得到: ${raw}`)
  }
  return n
}
