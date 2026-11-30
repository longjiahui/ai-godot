import { BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { logger } from './logger'

/** 创建主窗口。安全默认：contextIsolation 开启、nodeIntegration 关闭、sandbox 开启。 */
export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: 'anfogame',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f14',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      zoomFactor: 1 // 收编坐标换算依赖 CSS px == DIP，禁缩放
    }
  })

  win.once('ready-to-show', () => win.show())
  win.on('page-title-updated', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler((details) => {
    // 壳内不允许开新窗口，外链交给系统浏览器
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  logger.info('main window created')
  return win
}
