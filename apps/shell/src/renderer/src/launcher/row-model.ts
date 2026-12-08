/**
 * launcher 行投影纯函数（零 DOM / 零 vue / 零 IPC 别名依赖；tsconfig.node 白名单收录，node 测试直导）：
 * 行三态判定 / token 掩码 / 运行信息查找。useLauncher 的模块单例 infos 经包装函数注入本模块。
 */

import type { CompanionRuntimeInfo, ProjectMeta } from '../../../shared/ipc'

/** 列表行：path + 异步装载的元数据（null = 未登记/读取失败，可移除）。运行态不落行（infos 单源派生）。 */
export interface LauncherRow {
  path: string
  meta: ProjectMeta | null
  metaError: string | null
  /** 启动 invoke 在途（含静默/开窗/停止后的信息刷新窗口）；瞬态，不进 main 单源 */
  launching: boolean
}

export type RowPhase = 'idle' | 'launching' | 'running'

/** 行的运行信息（meta.id 对齐 main projectId；meta 未装载 = 未运行）。 */
export function infoOf(infos: Record<string, CompanionRuntimeInfo>, row: LauncherRow): CompanionRuntimeInfo | null {
  if (row.meta === null) return null
  return infos[row.meta.id] ?? null
}

/** 行三态（启动按钮渲染依据）：launching > 运行中 > 空闲。 */
export function rowPhase(infos: Record<string, CompanionRuntimeInfo>, row: LauncherRow): RowPhase {
  if (row.launching) return 'launching'
  if (infoOf(infos, row) !== null) return 'running'
  return 'idle'
}

/** token 掩码（展示面）：前 6 位 + 省略号；null/空 = 不可掩（sidecar 尚未 spawn）。 */
export function tokenMask(token: string | null): string | null {
  if (token === null || token === '') return null
  return `${token.slice(0, 6)}…`
}
