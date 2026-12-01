import { app, ipcMain } from 'electron'
import path from 'node:path'
import { createMainWindow } from './window'
import { EmbedController } from './win32/embed'
import { launchGodotDemo, resolveGodotPaths } from './godot/launcher'
import { logger } from './logger'
import { ServiceError } from './errors'
import { ChatService } from './chat/chat-service'
import { IPC, err, ok, isChatSendPayload, type Envelope, type StageRect } from '../shared/ipc'

let embedder: EmbedController | null = null
let chat: ChatService | null = null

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

/** 轻量结构守卫：IPC send 载荷不可信，非法形状直接丢弃并告警。 */
function isStageRect(v: unknown): v is StageRect {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return (
    typeof r['x'] === 'number' &&
    typeof r['y'] === 'number' &&
    typeof r['width'] === 'number' &&
    typeof r['height'] === 'number'
  )
}

app.whenReady().then(() => {
  const win = createMainWindow()

  embedder = new EmbedController({
    win,
    launch: (parentHwnd) => launchGodotDemo(resolveGodotPaths(app.getAppPath()), { embedParentHwnd: parentHwnd }),
    onEvent: (ev) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.events, ev)
    }
  })

  chat = new ChatService((ev) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.chatEvents, ev)
  })

  // 自动化/无人值守模式：显式 env 关闭自动收编（chat 活体验证与 M0 收编链路解耦）
  const autoEmbed = (process.env.ANFOGAME_AUTO_EMBED || '1') !== '0'
  handle(IPC.embed, () => {
    if (!autoEmbed) throw new ServiceError('E_EMBED_DISABLED', '自动收编已禁用（ANFOGAME_AUTO_EMBED=0）')
    return embedder?.embed()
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

  ipcMain.on(IPC.stageRect, (_ev, payload: unknown) => {
    if (!isStageRect(payload)) {
      logger.warn('stageRect payload rejected', JSON.stringify(payload))
      return
    }
    embedder?.setStageRect(payload)
  })

  win.on('resize', () => embedder?.reapplyRect())
  win.on('move', () => embedder?.reapplyRect())
  win.on('closed', () => {
    embedder?.dispose()
    embedder = null
    chat?.dispose()
    chat = null
  })

  logger.info('shell ready')
})

app.on('window-all-closed', () => app.quit())
