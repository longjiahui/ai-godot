/**
 * preload：contextBridge 暴露壳 API。
 * 通道名与载荷类型全部来自 shared/ipc.ts（单一事实来源），此处不定义任何新契约。
 * manager 页用项目/app 段；workspace 页用 chat/embed 段（同一 preload，按页面取用）。
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC,
  type ChatEvent,
  type ChatSendImage,
  type ChatThreadMeta,
  type ChatThreadPayload,
  type ChatThreadsListPayload,
  type CompanionStatus,
  type ConnectorSaveInput,
  type ConnectorTestResult,
  type ConnectorView,
  type EmbedPayload,
  type EmbedResult,
  type Envelope,
  type FsChangedEvent,
  type FsNode,
  type FsReadResult,
  type CompanionRuntimeInfo,
  type LaunchMode,
  type McpAuthMode,
  type McpConfigLayer,
  type McpConfigPayload,
  type McpServerEntryDto,
  type McpServerView,
  type ProjectCreateOutcome,
  type ProjectCreatePayload,
  type ProjectMeta,
  type ProjectPrecheck,
  type ProviderView,
  type ShellEvent,
  type SkillView,
  type StageRectReport
} from '../shared/ipc'

const api = {
  /* ----------------------------- 项目（manager 页） ----------------------------- */
  /** 读取项目元数据（project.json；未登记返回 null） */
  projectReadMeta: (path: string): Promise<Envelope<ProjectMeta | null>> => ipcRenderer.invoke(IPC.projectReadMeta, { path }),
  /** 三模式创建项目（template/empty/register 判别载荷；创建链可达数分钟） */
  projectCreate: (payload: ProjectCreatePayload): Promise<Envelope<ProjectCreateOutcome>> =>
    ipcRenderer.invoke(IPC.projectCreate, payload),
  /** 更新项目元数据（name/description/mcpAuth；description null = 清空） */
  projectUpdate: (payload: { path: string; name?: string; description?: string | null; mcpAuth?: McpAuthMode }): Promise<Envelope<ProjectMeta>> =>
    ipcRenderer.invoke(IPC.projectUpdate, payload),
  /** 登记预检（只读探测 project.godot / 插件 / 配套补丁） */
  projectPrecheck: (dir: string): Promise<Envelope<ProjectPrecheck>> => ipcRenderer.invoke(IPC.projectPrecheck, { dir }),
  /** 原生目录选择（openDirectory+createDirectory）；defaultPath 非空 = 对话框起始目录（缺省回落用户文档目录）；取消返回 null */
  dialogPickDirectory: (title: string, defaultPath?: string): Promise<Envelope<string | null>> =>
    ipcRenderer.invoke(IPC.dialogPickDirectory, { title, ...(defaultPath === undefined ? {} : { defaultPath }) }),

  /* ----------------------------- 应用（窗口流转） ----------------------------- */
  /** 启动项目配套；mode=window 额外开 workspace 窗（重复启动已有窗 = 聚焦，已有静默会话 = 挂窗升级）；返回项目元数据 */
  appLaunchProject: (path: string, mode: LaunchMode): Promise<Envelope<ProjectMeta>> =>
    ipcRenderer.invoke(IPC.appLaunchProject, { path, mode }),
  /** 停止项目配套（gateway/编辑器/试玩实例全套终止；窗开着则一并关闭） */
  appStopProject: (path: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.appStopProject, { path }),
  /** 全部运行中配套的运行信息（状态/窗口开合/地址/token；launcher 运行信息块数据源） */
  appCompanionList: (): Promise<Envelope<CompanionRuntimeInfo[]>> => ipcRenderer.invoke(IPC.appCompanionList),
  /** 查询本窗项目配套当前状态（main 单源；workspace 窗刷新后重播用；非 workspace 窗返回 null） */
  appCompanionStatusOf: (): Promise<Envelope<CompanionStatus | null>> =>
    ipcRenderer.invoke(IPC.appCompanionStatusOf),
  /** 订阅项目配套状态流；返回取消订阅函数 */
  onCompanionStatus: (cb: (status: CompanionStatus) => void): (() => void) => {
    const listener = (_e: unknown, status: CompanionStatus): void => cb(status)
    ipcRenderer.on(IPC.companionStatus, listener)
    return () => {
      ipcRenderer.removeListener(IPC.companionStatus, listener)
    }
  },

  /* ----------------------------- workspace（chat / 实机） ----------------------------- */
  /** 发送一条用户消息（触发 agent run；连接+模型 = connectorId/modelId 指定，发送时生效；images = 图片附件，载荷形状由 main 端校验） */
  chatSend: (text: string, connectorId: string, modelId: string, images?: ChatSendImage[]): Promise<Envelope<null>> =>
    ipcRenderer.invoke(IPC.chatSend, {
      text,
      connectorId,
      modelId,
      ...(images !== undefined && images.length > 0 ? { images } : {})
    }),
  /** 本地 File 的绝对路径（Electron ≥32 renderer 无 File.path；文件选择/拖拽附件取路径用） */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** 中止指定会话的在途 run（多会话并行：按 threadId 定向；无该 run 时 main 侧无害 no-op） */
  chatAbort: (threadId: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatAbort, { threadId }),
  /** 订阅 chat 事件流；返回取消订阅函数 */
  onChatEvent: (cb: (ev: ChatEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: ChatEvent): void => cb(ev)
    ipcRenderer.on(IPC.chatEvents, listener)
    return () => {
      ipcRenderer.removeListener(IPC.chatEvents, listener)
    }
  },
  /** 列出 chat 会话元数据（恒绑定本窗项目；含在途 run 归属） */
  chatThreadsList: (): Promise<Envelope<ChatThreadsListPayload>> => ipcRenderer.invoke(IPC.chatThreadsList),
  /** 新建 chat 会话（title 可省略） */
  chatThreadsNew: (title?: string): Promise<Envelope<ChatThreadMeta>> =>
    ipcRenderer.invoke(IPC.chatThreadsNew, title === undefined ? {} : { title }),
  /** 归档 chat 会话（软删标记） */
  chatThreadsArchive: (threadId: string): Promise<Envelope<ChatThreadMeta>> =>
    ipcRenderer.invoke(IPC.chatThreadsArchive, { threadId }),
  /** 切换会话：返回元数据 + 快照投影消息 */
  chatThreadsSelect: (threadId: string): Promise<Envelope<ChatThreadPayload>> =>
    ipcRenderer.invoke(IPC.chatThreadsSelect, { threadId }),
  /** 删除会话 */
  chatThreadsDelete: (threadId: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatThreadsDelete, { threadId }),
  /** chat agent 的 MCP 有效面（合并配置 + 连接状态；agent 模式触发单飞连接收敛后返回） */
  chatMcpServers: (): Promise<Envelope<McpServerView[]>> => ipcRenderer.invoke(IPC.chatMcpServers),
  /** chat agent 的 skills 列表（三根目录有效合并 + 来源标记） */
  chatSkills: (): Promise<Envelope<SkillView[]>> => ipcRenderer.invoke(IPC.chatSkills),
  /** 读取某层 MCP 原始配置（设置对话框编辑数据源） */
  chatMcpConfigGet: (layer: McpConfigLayer): Promise<Envelope<McpConfigPayload>> =>
    ipcRenderer.invoke(IPC.chatMcpConfigGet, { layer }),
  /** 保存某层 MCP server（校验 + 写回 + 重建 agent） */
  chatMcpServerSave: (layer: McpConfigLayer, name: string, entry: McpServerEntryDto): Promise<Envelope<null>> =>
    ipcRenderer.invoke(IPC.chatMcpServerSave, { layer, name, entry }),
  /** 删除某层 MCP server（写回 + 重建 agent） */
  chatMcpServerDelete: (layer: McpConfigLayer, name: string): Promise<Envelope<null>> =>
    ipcRenderer.invoke(IPC.chatMcpServerDelete, { layer, name }),
  /** 丢弃当前 agent 与 MCP 连接，下次 send 重建（手工改配置文件后的生效入口） */
  chatAgentReload: (): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatAgentReload),
  /** provider 白名单目录（后端定义的厂商接入定义投影） */
  chatProviders: (): Promise<Envelope<ProviderView[]>> => ipcRenderer.invoke(IPC.chatProvidersList),
  /** connector 列表（apiKey 恒掩码回显；含激活标记） */
  chatConnectors: (): Promise<Envelope<ConnectorView[]>> => ipcRenderer.invoke(IPC.chatConnectorsList),
  /** 保存 connector（新建/更新判别于 input.id；校验 + 写回） */
  chatConnectorSave: (input: ConnectorSaveInput): Promise<Envelope<null>> =>
    ipcRenderer.invoke(IPC.chatConnectorSave, input),
  /** 删除 connector（写回） */
  chatConnectorDelete: (id: string): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.chatConnectorDelete, { id }),
  /** 测试连接（GET /models 探测鉴权，零 token 成本；apiKey 留空 + 带 id = 用已存密钥） */
  chatConnectorTest: (input: ConnectorSaveInput): Promise<Envelope<ConnectorTestResult>> =>
    ipcRenderer.invoke(IPC.chatConnectorTest, input),
  /** 实机收编（官方 --wid 机制）；payload 缺省 = 整项目运行，{scenePath} = 直跑项目内指定场景 */
  embed: (payload?: EmbedPayload): Promise<Envelope<EmbedResult>> => ipcRenderer.invoke(IPC.embed, payload ?? {}),
  /** 解除收编并停止 Godot 进程 */
  release: (): Promise<Envelope<null>> => ipcRenderer.invoke(IPC.release),
  /** 读取本窗项目文件树（受控遍历；无载荷，按窗绑定解析） */
  fsTree: (): Promise<Envelope<FsNode[]>> => ipcRenderer.invoke(IPC.fsTree),
  /** 读取本窗项目内单文件预览内容（受控读取：路径监禁 + 扩展白名单 + 大小上限；path = fs:tree 给出的相对路径） */
  fsRead: (path: string): Promise<Envelope<FsReadResult>> => ipcRenderer.invoke(IPC.fsRead, { path }),
  /** 订阅项目文件树变更流（main 合并去抖后推送）；返回取消订阅函数 */
  onFsEvent: (cb: (ev: FsChangedEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: FsChangedEvent): void => cb(ev)
    ipcRenderer.on(IPC.fsEvents, listener)
    return () => {
      ipcRenderer.removeListener(IPC.fsEvents, listener)
    }
  },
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
  }
}

contextBridge.exposeInMainWorld('shell', api)

export type ShellApi = typeof api
