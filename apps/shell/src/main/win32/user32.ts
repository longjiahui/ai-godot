/**
 * user32 Win32 API 的唯一 FFI 出口（koffi）。
 *
 * 约束：
 * - 全进程只允许本文件 import koffi / 声明原生签名；
 * - 业务层只调用这里导出的语义化封装，不得接触原始句柄操作。
 *
 * fail-fast：非 Windows 或 user32 加载失败在模块加载时立即抛错，不做静默降级。
 */

import koffi from 'koffi'
import { logger } from '../logger'
import { GW_OWNER } from './geometry'
import { isTargetWindow, type WindowCandidate } from './window-filter'

const user32 = koffi.load('user32.dll')

// ---- 基础窗口 API ----
const IsWindow = user32.func('bool IsWindow(intptr hwnd)')
const IsWindowVisible = user32.func('bool IsWindowVisible(intptr hwnd)')
const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(intptr hwnd, void *pidOut)')
const GetWindowLongPtrW = user32.func('intptr GetWindowLongPtrW(intptr hwnd, int nIndex)')
const SetWindowLongPtrW = user32.func('intptr SetWindowLongPtrW(intptr hwnd, int nIndex, intptr value)')
const SetParent = user32.func('intptr SetParent(intptr child, intptr parent)')
const GetParent = user32.func('intptr GetParent(intptr hwnd)')
const GetWindow = user32.func('intptr GetWindow(intptr hwnd, uint32 cmd)')
const SetWindowPos = user32.func(
  'bool SetWindowPos(intptr hwnd, intptr after, int x, int y, int cx, int cy, uint32 flags)'
)
const ShowWindow = user32.func('bool ShowWindow(intptr hwnd, int cmd)')

// ---- EnumWindows + 注册回调 ----
const wndEnumProc = koffi.proto('bool WndEnumProc(intptr hwnd, intptr lparam)')
const EnumWindows = user32.func('bool EnumWindows(WndEnumProc *proc, intptr lparam)')

export function isLiveWindow(hwnd: number): boolean {
  return IsWindow(hwnd)
}

export function getPidOfWindow(hwnd: number): number {
  const buf = Buffer.alloc(4)
  GetWindowThreadProcessId(hwnd, buf)
  return buf.readUInt32LE(0)
}

export function getWindowStyle(hwnd: number): number {
  return GetWindowLongPtrW(hwnd, -16)
}

export function getWindowExStyle(hwnd: number): number {
  return GetWindowLongPtrW(hwnd, -20)
}

export function setWindowStyle(hwnd: number, value: number): number {
  return Number(SetWindowLongPtrW(hwnd, -16, value))
}

export function setWindowExStyle(hwnd: number, value: number): number {
  return Number(SetWindowLongPtrW(hwnd, -20, value))
}

/** SetParent：把 child 变为 parent 的子窗口。调用方必须随后用 getParentOf 校验结果。 */
export function reparent(child: number, parent: number): void {
  SetParent(child, parent)
}

export function getParentOf(hwnd: number): number {
  return Number(GetParent(hwnd))
}

export function placeWindow(
  hwnd: number,
  x: number,
  y: number,
  width: number,
  height: number,
  flags: number
): void {
  SetWindowPos(hwnd, 0, x, y, width, height, flags >>> 0)
}

export function showWindow(hwnd: number, cmd: number): void {
  ShowWindow(hwnd, cmd)
}

/** 枚举全部顶层窗口的候选信息（过滤谓词在 window-filter，纯函数可测）。 */
export function collectTopLevelWindows(): WindowCandidate[] {
  const found: WindowCandidate[] = []
  const cb = koffi.register((hwndRaw: number | bigint) => {
    const hwnd = Number(hwndRaw)
    try {
      const pidBuf = Buffer.alloc(4)
      GetWindowThreadProcessId(hwnd, pidBuf)
      found.push({
        hwnd,
        pid: pidBuf.readUInt32LE(0),
        visible: IsWindowVisible(hwnd),
        owner: Number(GetWindow(hwnd, GW_OWNER)),
        parent: Number(GetParent(hwnd))
      })
    } catch (e) {
      // per-item 隔离：单窗口读取失败不中断整轮枚举，但必须留痕（不静默）
      logger.warn('EnumWindows per-window read failed', { hwnd, error: String(e) })
      found.push({ hwnd, pid: -1, visible: false, owner: -1, parent: -1 })
    }
    return true
  }, koffi.pointer(wndEnumProc))
  try {
    const ok = EnumWindows(cb, 0)
    if (!ok) logger.warn('EnumWindows returned false')
  } finally {
    koffi.unregister(cb)
  }
  return found
}

/** pid → 目标窗口 HWND（owner == expectedOwner）；找不到返回 null（调用方轮询重试）。 */
export function findWindowByPid(pid: number, expectedOwner: number): number | null {
  const hit = collectTopLevelWindows().find((w) => isTargetWindow(w, pid, expectedOwner))
  return hit ? hit.hwnd : null
}
