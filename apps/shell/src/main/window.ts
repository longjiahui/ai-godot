import { BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { logger } from './logger'
import { resourceFile } from './assets'

export type WindowPage = 'launcher' | 'workspace'

/** workspace 页 URL query：projectId（窗口绑定项目，页面不可切换）。 */
export interface WorkspaceParams {
  projectId: string
}

function pageUrl(page: WindowPage, params?: WorkspaceParams): { file?: string; search: string } {
  const search = new URLSearchParams()
  search.set('page', page)
  if (page === 'workspace' && params !== undefined) search.set('projectId', params.projectId)
  return { search: search.toString() }
}

/** 创建窗口（launcher / workspace 共用渲染 bundle，URL query 区分页面）。 */
export function createWindow(page: WindowPage, params?: WorkspaceParams): BrowserWindow {
  // 尺寸按页面区分：launcher（项目选择窗）紧凑（默认 480，最小 200）；workspace 保持宽幅
  const isLauncher = page === 'launcher'
  const win = new BrowserWindow({
    width: isLauncher ? 480 : 1280,
    height: 800,
    minWidth: isLauncher ? 200 : 960,
    minHeight: 600,
    title: page === 'launcher' ? 'AnfoGame' : 'anfogame',
    // 窗口/任务栏图标（品牌 mark = 手柄 + 火花；托盘复用同一资源）
    icon: resourceFile('logo-256.png'),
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

  const { search } = pageUrl(page, params)
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?${search}`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { search })
  }

  logger.info('window created', { page })
  return win
}
