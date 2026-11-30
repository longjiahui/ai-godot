import { app, ipcMain } from 'electron'
import path from 'node:path'
import { createMainWindow } from './window'
import { EmbedController } from './win32/embed'
import { launchGodotDemo, resolveGodotPaths } from './godot/launcher'
import { logger } from './logger'
import { ServiceError } from './errors'
import { IPC, err, ok, type Envelope, type StageRect } from '../shared/ipc'

let embedder: EmbedController | null = null

/**
 * IPC invoke 统一包装：业务错误（ServiceError）映射为响应信封，
 * 非业务错误原样 rethrow 交运行时序列化回 renderer（fail-fast，不吞栈）。
 */
function handle<R>(channel: string, fn: () => R | Promise<R>): void {
  ipcMain.handle(channel, async () => {
    try {
      return ok(await fn())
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

  handle(IPC.embed, () => embedder?.embed())
  handle(IPC.release, () => {
    embedder?.release()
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
  })

  logger.info('shell ready')
})

app.on('window-all-closed', () => app.quit())
