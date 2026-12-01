/**
 * 窗口手术 worker（koffi FFI 专用线程）：
 * SetWindowPos 会向目标窗口发同步跨进程消息（WM_WINDOWPOSCHANGING），目标进程
 * （Godot 渲染实例）主线程卡顿时调用方被无限期阻塞——在 Electron 主线程上执行
 * 会拖死主进程消息泵（M2/M3 挂死根因）。全部窗口手术在此 worker 执行：
 * worker 被阻塞只影响单次手术，主进程照常泵消息，调度器超时重建 worker。
 *
 * 协议（fire-and-forget，latest-wins）：{ id, hwnd, x, y, width, height, flags } →
 * { id, ok, skipped?, reason? }。挂起窗口跳过手术（IsHungAppWindow，主线程同款守卫）。
 */

import { parentPort } from 'node:worker_threads'
import koffi from 'koffi'

const user32 = koffi.load('user32.dll')
const IsWindow = user32.func('bool IsWindow(intptr hwnd)')
const IsHungAppWindow = user32.func('bool IsHungAppWindow(intptr hwnd)')
const SetWindowPos = user32.func('bool SetWindowPos(intptr hwnd, intptr after, int x, int y, int cx, int cy, uint32 flags)')

interface Job {
  id: number
  hwnd: number
  x: number
  y: number
  width: number
  height: number
  flags: number
}

parentPort?.on('message', (job: Job) => {
  const { id, hwnd, x, y, width, height, flags } = job
  try {
    // 与主线程同款守卫：失效/挂起窗口拒绝手术（跳过，等待 exit 事件收敛）
    if (!IsWindow(hwnd)) {
      parentPort?.postMessage({ id, ok: false, skipped: true, reason: 'window-gone' })
      return
    }
    if (IsHungAppWindow(hwnd)) {
      parentPort?.postMessage({ id, ok: false, skipped: true, reason: 'window-hung' })
      return
    }
    const ok = SetWindowPos(hwnd, 0, x, y, width, height, flags >>> 0)
    parentPort?.postMessage({ id, ok: ok === true || ok === 1, skipped: false })
  } catch (e) {
    parentPort?.postMessage({ id, ok: false, skipped: false, reason: String(e).slice(0, 200) })
  }
})
