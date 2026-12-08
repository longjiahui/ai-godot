/**
 * 系统托盘（常驻生命周期锚点）。
 *
 * 双击托盘 = 切换 launcher 显隐；右键菜单 = 「打开 Launcher」+「退出」。
 * 托盘是应用在「窗口全关」后仍存活的唯一理由：删除 tray 引用会被 GC → 托盘消失，故模块级持有。
 * 图标加载失败 = fail-fast（抛错，交由 index.ts 退出），避免出现「无托盘又无窗口」的死进程。
 */
import { app, Menu, Tray, nativeImage } from 'electron'
import { logger } from './logger'
import { resourceFile } from './assets'
import { markQuitting, showLauncher, toggleLauncher } from './launcher-window'

let tray: Tray | null = null

/** 创建托盘（幂等）。图标文件缺失/损坏 → 抛错。 */
export function createTray(): void {
  if (tray !== null) return
  const iconPath = resourceFile('logo-32.png')
  const icon = nativeImage.createFromPath(iconPath)
  if (icon.isEmpty()) {
    throw new Error(`托盘图标加载失败（文件缺失或损坏）: ${iconPath}`)
  }

  tray = new Tray(icon)
  tray.setToolTip('AnfoGame')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 Launcher', click: () => showLauncher() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          markQuitting()
          app.quit()
        }
      }
    ])
  )
  tray.on('double-click', () => toggleLauncher())
  logger.info('tray created')
}

/** 销毁托盘（仅退出流程；幂等）。 */
export function destroyTray(): void {
  tray?.destroy()
  tray = null
}
