/**
 * manager 页数据面（launcher 单例）：项目发现 = localStorage 路径列表（`anfogame.project-paths`）
 * + 逐行 IPC readMeta（磁盘事实源 .anfogame/project.json）。启动前校验目录存在，失同步以磁盘为准。
 * 「移除出列表」即归档（目录与数据不动，重新添加即找回）；重复启动同项目 = 聚焦（main 单点）。
 */

import { ref } from 'vue'
import type { ProjectMeta } from '../../../shared/ipc'
import { callShell, isShellError, type ShellError } from '@/lib/shell'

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

/** 列表行：path + 异步装载的元数据（null = 未登记/读取失败，可移除）。 */
export interface LauncherRow {
  path: string
  meta: ProjectMeta | null
  metaError: string | null
  launching: boolean
  running: boolean
}

const rows = ref<LauncherRow[]>([])
const runningIds = ref<string[]>([])
const listError = ref<ShellError | null>(null)
const booting = ref(false)

function pathsRef(): string[] {
  return loadPaths()
}

async function refreshRunning(): Promise<void> {
  try {
    runningIds.value = await callShell(window.shell.appRunningProjects())
  } catch {
    runningIds.value = []
  }
}

/** 装载列表：读 localStorage paths → 并行 readMeta（含目录失同步检测）。 */
async function reload(): Promise<void> {
  booting.value = true
  listError.value = null
  const paths = pathsRef()
  const next: LauncherRow[] = []
  for (const p of paths) {
    const row: LauncherRow = { path: p, meta: null, metaError: null, launching: false, running: false }
    try {
      row.meta = await callShell(window.shell.projectReadMeta(p))
      if (row.meta === null) row.metaError = '未登记（缺 .anfogame/project.json）'
    } catch (e) {
      row.metaError = e instanceof Error ? e.message : String(e)
    }
    row.running = row.meta !== null && runningIds.value.includes(row.meta.id)
    next.push(row)
  }
  rows.value = next
  booting.value = false
}

/** 添加项目（登记）：pickDirectory 由组件驱动；此处仅登记已选目录（含 project.godot 校验在 main）。 */
async function addDiscovered(dir: string, injectPlugin: boolean): Promise<ProjectMeta> {
  const outcome = await callShell(
    window.shell.projectCreate({ mode: 'register', dir, injectPlugin })
  )
  const paths = pathsRef()
  if (!paths.includes(outcome.project.path)) {
    savePaths([...paths, outcome.project.path])
  }
  await reload()
  await refreshRunning()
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

/** 启动项目配套（main 单点：开 workspace 窗 + 起配套；重复启动 = 聚焦）。 */
async function launch(path: string): Promise<void> {
  const row = rows.value.find((r) => r.path === path)
  if (row !== undefined) row.launching = true
  try {
    await callShell(window.shell.appLaunchProject(path))
    await refreshRunning()
    listError.value = null
  } catch (e) {
    if (isShellError(e)) listError.value = e
    throw e
  } finally {
    if (row !== undefined) row.launching = false
  }
}

export function useLauncher() {
  return {
    rows,
    runningIds,
    listError,
    booting,
    reload,
    refreshRunning,
    addDiscovered,
    addPathToList,
    removeFromList,
    updateMeta,
    launch
  }
}

/** 行错误聚合（列表渲染用）。 */
export function rowErrorText(row: LauncherRow): string | null {
  return row.metaError
}
