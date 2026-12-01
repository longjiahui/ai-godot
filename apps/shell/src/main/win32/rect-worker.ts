/**
 * 窗口手术 worker（koffi FFI 专用线程）：
 * SetWindowPos 会向目标窗口发同步跨进程消息（WM_WINDOWPOSCHANGING），目标进程
 * （Godot 渲染实例）主线程卡顿时调用方被无限期阻塞——在 Electron 主线程上执行
 * 会拖死主进程消息泵（M2/M3 挂死根因）。全部窗口手术在此 worker 执行：
 * worker 被阻塞只影响单次手术，主进程照常泵消息，调度器超时重建 worker。
 *
 * 协议（单飞 latest-wins，见 rect-scheduler）：{ id, hwnd, x, y, width, height, flags } →
 * { id, ok, skipped?, reason? }。
 *
 * 注意：**不做 IsHungAppWindow 挂起跳过**（DESIGN §4 已知观察：该判定对正常运行的
 * --wid Godot 窗口可能恒为 true——失焦消息等待模式所致，不可作健康判据；曾作为手术
 * 前置守卫导致「窗口跟随拖动片刻后永久停止」）。真挂起窗口由调度器超时重建兜底：
 * 卡死的 native 调用只占用本 worker 线程，5s 后新 worker 接管派发。
 */

import { parentPort } from 'node:worker_threads'
import koffi from 'koffi'

const user32 = koffi.load('user32.dll')
const IsWindow = user32.func('bool IsWindow(intptr hwnd)')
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
    // 失效句柄（窗口已销毁）直接跳过；挂起不跳过——真挂起由调度器超时重建兜底
    if (!IsWindow(hwnd)) {
      parentPort?.postMessage({ id, ok: false, skipped: true, reason: 'window-gone' })
      return
    }
    const ok = SetWindowPos(hwnd, 0, x, y, width, height, flags >>> 0)
    parentPort?.postMessage({ id, ok: ok === true || ok === 1, skipped: false })
  } catch (e) {
    parentPort?.postMessage({ id, ok: false, skipped: false, reason: String(e).slice(0, 200) })
  }
})
