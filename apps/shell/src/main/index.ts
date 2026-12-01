import { app, ipcMain } from 'electron'
import path from 'node:path'
import { createMainWindow } from './window'
import { EmbedController, type PlayTarget } from './win32/embed'
import { RectScheduler } from './win32/rect-scheduler'
import { createStageRectGate } from './win32/stage-gate'
import { launchGodotDemo, launchGodotProject, resolveGodotPaths } from './godot/launcher'
import { logger } from './logger'
import { ServiceError } from './errors'
import { pickDirectory } from './dialogs'
import { ChatService } from './chat/chat-service'
import { ProjectService } from './projects/project-service'
import { GatewayManager } from './gateway/manager'
import {
  IPC,
  err,
  ok,
  isChatSendPayload,
  isEmbedPayload,
  isProjectCreatePayload,
  isProjectPrecheckPayload,
  isProjectRefPayload,
  isProjectSelectPayload,
  isProjectUpdatePayload,
  isThreadCreatePayload,
  isThreadListPayload,
  isThreadRefPayload,
  isThreadRenamePayload
} from '../shared/ipc'

let embedder: EmbedController | null = null
let chat: ChatService | null = null
let projects: ProjectService | null = null
let gateway: GatewayManager | null = null
let rects: RectScheduler | null = null

// 活体验证/调试通道：显式 env 才开启 CDP（app ready 前 appendSwitch；默认关闭，产品行为不变）。
// 45 实测：命令行 --remote-debugging-port 开关不生效，必须走 appendSwitch。
const cdpPort = process.env.ANFOGAME_CDP_PORT || ''
if (cdpPort !== '') app.commandLine.appendSwitch('remote-debugging-port', cdpPort)

/**
 * IPC invoke 统一包装：业务错误（ServiceError）映射为响应信封，
 * 非业务错误原样 rethrow 交运行时序列化回 renderer（fail-fast，不吞栈）。
 */
function handle<R>(channel: string, fn: (payload: unknown) => R | Promise<R>): void {
  ipcMain.handle(channel, async (_event, payload: unknown) => {
    try {
      return ok(await fn(payload))
    } catch (e) {
      if (e instanceof ServiceError) return err(e.code, e.message)
      throw e
    }
  })
}

/** 轻量结构守卫已上移：stage-rect 载荷校验在 shared/ipc.ts（isStageRectReport）+ stage-gate（时序）。 */

app.whenReady().then(() => {
  const win = createMainWindow()
  const appRoot = app.getAppPath()
  const godotPaths = resolveGodotPaths(appRoot)

  gateway = new GatewayManager(appRoot)

  // 窗口手术调度器：FFI 在 worker 线程执行（SetWindowPos 同步跨进程消息会阻塞主泵——挂死根治）；
  // 产物 out/main/rect-worker.js 与本文件同目录（electron-vite 第二入口）。
  // worker 重建恢复后重放当前矩形（embedder 可能在其后才创建，用闭包延迟取用）
  rects = new RectScheduler(__dirname, { onRecovered: () => embedder?.reapplyRect() })

  embedder = new EmbedController({
    win,
    launch: (parentHwnd, target: PlayTarget) =>
      target.kind === 'demo'
        ? launchGodotDemo(godotPaths, { embedParentHwnd: parentHwnd })
        : launchGodotProject(godotPaths, target.projectPath, { embedParentHwnd: parentHwnd }),
    rects,
    onEvent: (ev) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.events, ev)
    }
  })

  projects = new ProjectService(gateway)
  chat = new ChatService(gateway, (ev) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.chatEvents, ev)
  })

  // 自动化/无人值守模式：显式 env 关闭自动收编（chat 活体验证与 M0 收编链路解耦）
  const autoEmbed = (process.env.ANFOGAME_AUTO_EMBED || '1') !== '0'
  handle(IPC.embed, async (payload: unknown) => {
    if (!isEmbedPayload(payload)) throw new ServiceError('E_EMBED_BAD_PAYLOAD', 'shell:embed 载荷形状非法')
    if (!autoEmbed) throw new ServiceError('E_EMBED_DISABLED', '自动收编已禁用（ANFOGAME_AUTO_EMBED=0）')
    const target: PlayTarget =
      payload?.projectId !== undefined
        ? { kind: 'project', projectPath: await projects!.resolveProjectPath(payload.projectId) }
        : { kind: 'demo' }
    return embedder!.embed(target)
  })
  handle(IPC.release, () => {
    embedder?.release()
    return null
  })
  handle(IPC.chatSend, (payload: unknown) => {
    if (!isChatSendPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:send 载荷形状非法')
    return chat!.send(payload.text)
  })
  handle(IPC.chatAbort, () => {
    chat!.abort()
    return null
  })
  handle(IPC.chatThreadsList, (payload: unknown) => {
    if (!isThreadListPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:list 载荷形状非法')
    return chat!.listThreads(payload?.projectId !== undefined && payload.projectId !== '' ? { projectId: payload.projectId } : undefined)
  })
  handle(IPC.chatThreadsNew, (payload: unknown) => {
    if (!isThreadCreatePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:new 载荷形状非法')
    const title = payload.title !== undefined && payload.title !== '' ? payload.title : undefined
    return chat!.newThread(payload.projectId, title)
  })
  handle(IPC.chatThreadsArchive, (payload: unknown) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:archive 载荷形状非法')
    return chat!.archiveThread(payload.threadId)
  })
  handle(IPC.chatThreadsSelect, (payload: unknown) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:select 载荷形状非法')
    return chat!.selectThread(payload.threadId)
  })
  handle(IPC.chatThreadsRename, (payload: unknown) => {
    if (!isThreadRenamePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:rename 载荷形状非法')
    return chat!.renameThread(payload.threadId, payload.title)
  })
  handle(IPC.chatThreadsDelete, (payload: unknown) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:delete 载荷形状非法')
    return chat!.deleteThread(payload.threadId)
  })
  handle(IPC.projectList, () => projects!.list())
  handle(IPC.projectSelect, (payload: unknown) => {
    if (!isProjectSelectPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:select 载荷形状非法')
    return projects!.select(payload.projectId)
  })
  handle(IPC.projectCreate, (payload: unknown) => {
    if (!isProjectCreatePayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:create 载荷形状非法')
    return projects!.create(payload)
  })
  handle(IPC.projectUpdate, (payload: unknown) => {
    if (!isProjectUpdatePayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:update 载荷形状非法')
    return projects!.update(payload)
  })
  handle(IPC.projectArchive, (payload: unknown) => {
    if (!isProjectRefPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:archive 载荷形状非法')
    return projects!.archive(payload.projectId)
  })
  handle(IPC.projectRegisterPrecheck, (payload: unknown) => {
    if (!isProjectPrecheckPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:register-precheck 载荷形状非法')
    return projects!.precheckRegisterDir(payload.dir)
  })
  handle(IPC.projectTestRun, (payload: unknown) => {
    if (!isProjectRefPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:test-run 载荷形状非法')
    return projects!.testRun(payload.projectId)
  })
  handle(IPC.dialogPickDirectory, (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null || typeof (payload as Record<string, unknown>)['title'] !== 'string') {
      throw new ServiceError('E_DIALOG_BAD_PAYLOAD', 'dialog:pick-directory 载荷形状非法')
    }
    return pickDirectory((payload as { title: string }).title)
  })

  // 跟随矩形上报流：传输端时序门（streamId+seq 单调，乱序/重放丢弃）
  const stageGate = createStageRectGate()
  ipcMain.on(IPC.stageRect, (_ev, payload: unknown) => {
    const rect = stageGate.accept(payload)
    if (rect === null) {
      logger.warn('stageRect payload rejected（形状非法或时序过期）')
      return
    }
    embedder?.setStageRect(rect)
  })

  win.on('resize', () => embedder?.reapplyRect())
  win.on('move', () => embedder?.reapplyRect())
  win.on('closed', () => {
    embedder?.dispose()
    embedder = null
    chat?.dispose()
    chat = null
    gateway?.dispose()
    gateway = null
    rects?.dispose()
    rects = null
  })

  logger.info('shell ready')
})

app.on('window-all-closed', () => app.quit())
