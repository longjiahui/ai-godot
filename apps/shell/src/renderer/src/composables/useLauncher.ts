/**
 * manager 页数据面（launcher 单例）：项目发现 = localStorage 路径列表（`anfogame.project-paths`）
 * + 逐行 IPC readMeta（磁盘事实源 .anfogame/project.json）。启动前校验目录存在，失同步以磁盘为准。
 * 「移除出列表」即归档（目录与数据不动，重新添加即找回）。
 * 运行信息单源 = main `app:companion-list`（状态/窗口开合/地址/token，按 projectId 索引）；
 * 广播 `app:companion-status` 作失效信号重拉；行三态 = rowPhase 纯函数（launching 期 = 组件本地瞬态）。
 */

import { ref } from 'vue'
import type { CompanionRuntimeInfo, LaunchMode, McpAuthMode, ProjectMeta } from '../../../shared/ipc'
import {
  infoOf as infoOfPure,
  rowPhase as rowPhasePure,
  type LauncherRow,
  type RowPhase
} from '@/launcher/row-model'
import { callShell, isShellError, type ShellError } from '@/lib/shell'

/** 行投影纯函数面（SSOT = @/launcher/row-model，零 DOM 模块；此处只绑定模块单例 infos）。 */
export { tokenMask, mcpAuthLabel, mcpAuthStatusText, mcpAuthWarning } from '@/launcher/row-model'
export type { LauncherRow, RowPhase } from '@/launcher/row-model'

const PATHS_KEY = 'anfogame.project-paths'

function loadPaths(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PATHS_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}

function savePaths(paths: string[]): void {
  localStorage.setItem(PATHS_KEY, JSON.stringify(paths))
}

const rows = ref<LauncherRow[]>([])
/** 运行信息（projectId → info）：main 单源的本地投影，广播失效信号 + invoke 后重拉收敛。 */
const infos = ref<Record<string, CompanionRuntimeInfo>>({})
const listError = ref<ShellError | null>(null)
const booting = ref(false)

function pathsRef(): string[] {
  return loadPaths()
}

/** 行的运行信息（模块单例 infos 绑定便捷面；纯函数 SSOT = @/launcher/row-model）。 */
export function infoOf(row: LauncherRow): CompanionRuntimeInfo | null {
  return infoOfPure(infos.value, row)
}

/** 行三态（模块单例 infos 绑定便捷面）。 */
export function rowPhase(row: LauncherRow): RowPhase {
  return rowPhasePure(infos.value, row)
}

/** 拉取运行信息（main 单源；失败清空投影——陈旧「运行中」比诚实空载更危险）。 */
async function refreshInfos(): Promise<void> {
  try {
    const list = await callShell(window.shell.appCompanionList())
    const next: Record<string, CompanionRuntimeInfo> = {}
    for (const info of list) next[info.projectId] = info
    infos.value = next
  } catch {
    infos.value = {}
  }
}

/** 装载列表：读 localStorage paths → 并行 readMeta（含目录失同步检测）。 */
async function reload(): Promise<void> {
  booting.value = true
  listError.value = null
  const paths = pathsRef()
  const next: LauncherRow[] = []
  for (const p of paths) {
    const row: LauncherRow = { path: p, meta: null, metaError: null, launching: false }
    try {
      row.meta = await callShell(window.shell.projectReadMeta(p))
      if (row.meta === null) row.metaError = '未登记（缺 .anfogame/project.json）'
    } catch (e) {
      row.metaError = e instanceof Error ? e.message : String(e)
    }
    next.push(row)
  }
  rows.value = next
  booting.value = false
}

/** 添加项目（登记）：pickDirectory 由组件驱动；此处仅登记已选目录（含 project.godot 校验在 main）。 */
async function addDiscovered(dir: string, injectPlugin: boolean): Promise<ProjectMeta> {
  const outcome = await callShell(window.shell.projectCreate({ mode: 'register', dir, injectPlugin }))
  const paths = pathsRef()
  if (!paths.includes(outcome.project.path)) {
    savePaths([...paths, outcome.project.path])
  }
  await reload()
  await refreshInfos()
  return outcome.project
}

function addPathToList(path: string): void {
  const paths = pathsRef()
  if (!paths.includes(path)) savePaths([...paths, path])
}

function removeFromList(path: string): void {
  savePaths(pathsRef().filter((p) => p !== path))
  void reload()
}

async function updateMeta(path: string, patch: { name?: string; description?: string | null }): Promise<void> {
  await callShell(window.shell.projectUpdate({ path, ...patch }))
  await reload()
}

/**
 * 设置项目的 MCP 面鉴权模式（落 project.json；仅 /mcp 面受影响）。
 * 生效于下次启动：鉴权模式是 spawn 期参数，运行中的实例不变（行内状态行据此标注「下次启动后生效」）。
 */
async function setMcpAuth(path: string, mcpAuth: McpAuthMode): Promise<void> {
  const updated = await callShell(window.shell.projectUpdate({ path, mcpAuth }))
  const row = rows.value.find((r) => r.path === path)
  if (row !== undefined) row.meta = updated
}

/** 启动项目配套（main 单点）：mode=window 确保配套+窗（重复 = 聚焦/挂窗升级）；mode=silent 只确保配套。 */
async function launch(path: string, mode: LaunchMode): Promise<void> {
  const row = rows.value.find((r) => r.path === path)
  if (row !== undefined) row.launching = true
  try {
    await callShell(window.shell.appLaunchProject(path, mode))
    await refreshInfos()
    listError.value = null
  } catch (e) {
    if (isShellError(e)) listError.value = e
    throw e
  } finally {
    if (row !== undefined) row.launching = false
  }
}

/** 停止项目配套（全套终止；窗开着则一并关闭），随后收敛运行信息。 */
async function stop(path: string): Promise<void> {
  await callShell(window.shell.appStopProject(path))
  await refreshInfos()
}

/** 打开 workspace 窗（静默会话 = 挂窗升级；已有窗 = 聚焦；未运行 = 等价正常启动）。 */
function openWindow(path: string): Promise<void> {
  return launch(path, 'window')
}

export function useLauncher() {
  return {
    rows,
    infos,
    listError,
    booting,
    reload,
    refreshInfos,
    addDiscovered,
    addPathToList,
    removeFromList,
    updateMeta,
    setMcpAuth,
    launch,
    stop,
    openWindow
  }
}

/** 行错误聚合（列表渲染用）。 */
export function rowErrorText(row: LauncherRow): string | null {
  return row.metaError
}
