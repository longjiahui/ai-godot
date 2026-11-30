/**
 * preload：contextBridge 暴露壳 API。
 * 通道名与载荷类型全部来自 shared/ipc.ts（单一事实来源），此处不定义任何新契约。
 */

import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type EmbedResult, type Envelope, type ShellEvent, type StageRect } from '../shared/ipc'

const api = {
  /** 启动 Godot demo 并收编其窗口 */
  embed: (): Promise<Envelope<EmbedResult>> => ipcRenderer.invoke(IPC.embed),
  /** 解除收编并停止 Godot 进程 */
  release: (): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.release),
  /** 推送占位 div 矩形（DIP，相对内容区） */
  setStageRect: (rect: StageRect): void => {
    ipcRenderer.send(IPC.stageRect, rect)
  },
  /** 订阅主进程生命周期事件；返回取消订阅函数 */
  onShellEvent: (cb: (ev: ShellEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: ShellEvent): void => cb(ev)
    ipcRenderer.on(IPC.events, listener)
    return () => {
      ipcRenderer.removeListener(IPC.events, listener)
    }
  }
}

contextBridge.exposeInMainWorld('shell', api)

export type ShellApi = typeof api
