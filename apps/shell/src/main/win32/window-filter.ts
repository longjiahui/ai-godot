/**
 * 目标窗口过滤谓词（纯函数，供 EnumWindows 结果筛选，可单测）。
 */

export interface WindowCandidate {
  hwnd: number
  pid: number
  visible: boolean
  /** GW_OWNER 结果：owned 模式下为 Electron 窗口 HWND，顶层为 0 */
  owner: number
  /** GetParent 结果（对 owned 顶层窗口同样返回 owner） */
  parent: number
}

/**
 * 目标窗口：pid 匹配 + 可见 + 属主匹配（EnumWindows 只枚举顶层与 owned 窗口，不含 child）。
 * - 官方 --wid 收编：expectedOwner = Electron 窗口 HWND（游戏创建 owned 无边框窗口）；
 * - 兜底浮动检测：expectedOwner = 0（无属主顶层窗口）。
 */
export function isTargetWindow(w: WindowCandidate, pid: number, expectedOwner: number): boolean {
  return w.pid === pid && w.visible && w.owner === expectedOwner
}
