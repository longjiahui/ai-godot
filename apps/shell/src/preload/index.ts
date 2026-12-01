/**
 * preload：contextBridge 暴露壳 API。
 * 通道名与载荷类型全部来自 shared/ipc.ts（单一事实来源），此处不定义任何新契约。
 */

import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC,
  type ChatEvent,
  type ChatThreadMeta,
  type ChatThreadPayload,
  type EmbedPayload,
  type EmbedResult,
  type Envelope,
  type ProjectCreateResult,
  type ProjectInfo,
  type ShellEvent,
  type StageRectReport,
  type TestRunResult
} from '../shared/ipc'

const api = {
  /** 启动 Godot 并收编其窗口（缺省官方 demo；带 projectId = 项目感知试玩） */
  embed: (payload?: EmbedPayload): Promise<Envelope<EmbedResult>> => ipcRenderer.invoke(IPC.embed, payload ?? {}),
  /** 解除收编并停止 Godot 进程 */
  release: (): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.release),
  /** 推送跟随 div 的矩形上报流（streamId+seq 单调，DIP，相对内容区） */
  setStageRect: (report: StageRectReport): void => {
    ipcRenderer.send(IPC.stageRect, report)
  },
  /** 订阅主进程生命周期事件；返回取消订阅函数 */
  onShellEvent: (cb: (ev: ShellEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: ShellEvent): void => cb(ev)
    ipcRenderer.on(IPC.events, listener)
    return () => {
      ipcRenderer.removeListener(IPC.events, listener)
    }
  },
  /** 发送一条用户消息（触发 agent run）；载荷形状由 main 端校验 */
  chatSend: (text: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatSend, { text }),
  /** 中止当前 run */
  chatAbort: (): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatAbort),
  /** 订阅 chat 事件流；返回取消订阅函数 */
  onChatEvent: (cb: (ev: ChatEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: ChatEvent): void => cb(ev)
    ipcRenderer.on(IPC.chatEvents, listener)
    return () => {
      ipcRenderer.removeListener(IPC.chatEvents, listener)
    }
  },
  /** 列出 chat 会话（元数据，不含消息） */
  chatThreadsList: (): Promise<Envelope<ChatThreadMeta[]>> => ipcRenderer.invoke(IPC.chatThreadsList),
  /** 新建 chat 会话（title 可省略） */
  chatThreadsNew: (title?: string): Promise<Envelope<ChatThreadMeta>> =>
    ipcRenderer.invoke(IPC.chatThreadsNew, title === undefined ? {} : { title }),
  /** 切换会话：返回元数据 + 快照投影消息 */
  chatThreadsSelect: (threadId: string): Promise<Envelope<ChatThreadPayload>> =>
    ipcRenderer.invoke(IPC.chatThreadsSelect, { threadId }),
  /** 重命名会话 */
  chatThreadsRename: (threadId: string, title: string): Promise<Envelope<ChatThreadMeta>> =>
    ipcRenderer.invoke(IPC.chatThreadsRename, { threadId, title }),
  /** 删除会话 */
  chatThreadsDelete: (threadId: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatThreadsDelete, { threadId }),
  /** 列出 gateway 注册的项目 */
  projectList: (): Promise<Envelope<ProjectInfo[]>> => ipcRenderer.invoke(IPC.projectList),
  /** 从模板建项目（path 可省略 → gateway 缺省根） */
  projectCreate: (name: string, path?: string): Promise<Envelope<ProjectCreateResult>> =>
    ipcRenderer.invoke(IPC.projectCreate, path === undefined ? { name } : { name, path }),
  /** 跑项目 headless 测试 */
  projectTestRun: (projectId: string): Promise<Envelope<TestRunResult>> => ipcRenderer.invoke(IPC.projectTestRun, { projectId })
}

contextBridge.exposeInMainWorld('shell', api)

export type ShellApi = typeof api
