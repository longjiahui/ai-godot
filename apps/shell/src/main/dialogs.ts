/**
 * 原生对话框编排（main 进程单点）：renderer 无 Node/Electron 权限，目录选择经 IPC 进来。
 * openDirectory + createDirectory：Windows 系统选框支持就地新建文件夹（创建目标可为新空目录）。
 */

import { app, dialog } from 'electron'
import { ServiceError } from './errors'
import { logger } from './logger'

/**
 * 原生目录选择：用户取消返回 null；选中返回规范绝对路径。
 * defaultPath 非空 = 对话框起始目录；缺省/空串回落用户文档目录（manager 新建链路约定的起始位置）。
 */
export async function pickDirectory(title: string, defaultPath?: string): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title,
    defaultPath: defaultPath || app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  const picked = result.filePaths[0]
  if (picked === undefined) return null
  logger.info('directory picked', { picked })
  return picked
}

/** 防御：channel 载荷形状非法时的统一业务错误（与 IPC 信封风格一致）。 */
export function badDialogPayload(): ServiceError {
  return new ServiceError('E_DIALOG_BAD_PAYLOAD', 'dialog:pick-directory 载荷形状非法')
}
