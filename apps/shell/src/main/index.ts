import { app, BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { logger } from './logger'
import { showLauncher, hideLauncher, markQuitting } from './launcher-window'
import { createTray } from './tray'
import { ServiceError } from './errors'
import { pickDirectory } from './dialogs'
import { CompanionRegistry } from './companion'
import { readProjectTree } from './fs/tree'
import { readProjectFile } from './fs/read'
import type { PlayTarget } from './win32/embed'
import {
  createProjectFromTemplate,
  precheckRegisterDir,
  readProjectMeta,
  registerExistingProject,
  updateProjectMeta,
  createRegistryContext,
  type ProjectMeta as RegistryProjectMeta,
  type ProjectCreateOutcome as RegistryProjectCreateOutcome,
  type RegistryContext
} from './projects/registry'
import { resolveMcpAuth } from './mcp-auth'
import {
  IPC,
  err,
  ok,
  isChatSendPayload,
  isConnectorIdPayload,
  isConnectorSavePayload,
  isDialogPickDirectoryPayload,
  isEmbedPayload,
  isFsReadPayload,
  isLaunchProjectPayload,
  isMcpConfigGetPayload,
  isMcpServerDeletePayload,
  isMcpServerSavePayload,
  isProjectCreatePayload,
  isPathRefPayload,
  isProjectUpdatePayload,
  isThreadCreatePayload,
  isThreadRefPayload,
  type ProjectCreateOutcome,
  type ProjectMeta as ProjectMetaDto
} from '../shared/ipc'

let registryCtx: RegistryContext | null = null
let companion: CompanionRegistry | null = null

/**
 * 磁盘记录 → IPC DTO（补上解析后的 mcpAuth：project.json 显式值 > env > 内置默认，
 * 解析单点 = main/mcp-auth.ts；磁盘记录本身只存显式值，undefined = 未显式设置）。
 * mcpAuthExplicit 保留「是否显式设置」这一磁盘事实（解析后的值无法区分默认免鉴权与本意免鉴权）。
 */
function projectMetaDto(meta: RegistryProjectMeta): ProjectMetaDto {
  return { ...meta, mcpAuth: resolveMcpAuth(meta.mcpAuth ?? null), mcpAuthExplicit: meta.mcpAuth !== undefined }
}

/** 创建/登记结果 → IPC DTO（同样补解析后的 mcpAuth）。 */
function projectCreateDto(outcome: RegistryProjectCreateOutcome): ProjectCreateOutcome {
  return { ...outcome, project: projectMetaDto(outcome.project) }
}
/**
 * IPC invoke 统一包装：业务错误（ServiceError）映射为响应信封，
 * 非业务错误原样 rethrow 交运行时序列化回 renderer（fail-fast，不吞栈）。
 * workspace 级通道（chat/embed）按 sender 窗口定位所属项目配套会话（companion.byWindow）。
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

function handleWithSender<R>(
  channel: string,
  fn: (payload: unknown, event: IpcMainInvokeEvent) => R | Promise<R>
): void {
  ipcMain.handle(channel, async (event, payload: unknown) => {
    try {
      return ok(await fn(payload, event))
    } catch (e) {
      if (e instanceof ServiceError) return err(e.code, e.message)
      throw e
    }
  })
}

function sessionOf(event: IpcMainInvokeEvent | IpcMainEvent): NonNullable<ReturnType<CompanionRegistry['byWindow']>> {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win === null) throw new ServiceError('E_NO_COMPANION', 'sender 窗口不存在')
  const session = companion?.byWindow(win)
  if (session === undefined) {
    throw new ServiceError('E_NO_COMPANION', '当前窗口未绑定项目配套（仅 workspace 窗可用）')
  }
  return session
}

// 活体验证/调试通道：显式 env 才开启 CDP（app ready 前 appendSwitch；默认关闭，产品行为不变）。
// 45 实测：命令行 --remote-debugging-port 开关不生效，必须走 appendSwitch。
const cdpPort = process.env.ANFOGAME_CDP_PORT || ''
if (cdpPort !== '') app.commandLine.appendSwitch('remote-debugging-port', cdpPort)

// 单实例：应用常驻托盘后再次从快捷方式/exe 启动 → 不新开进程/托盘，直接唤出并聚焦 launcher。
// 未拿到锁 = 已有实例在跑 → 立即退出本进程（whenReady 回调里 guard 兜底，防竞态下建窗）。
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  app.on('second-instance', () => showLauncher())
}

app.whenReady().then(() => {
  if (!singleInstance) return
  // 启动首窗 = manager 页（项目发现/CRUD/启动；配套随 workspace 窗才加载）。
  // launcher 走单例模块（X=隐藏到托盘）；托盘是「窗口全关也不退出」的常驻锚点。
  showLauncher()
  try {
    createTray()
  } catch (e) {
    // 托盘创建失败 = 窗口全关后将出现无托盘死进程 → fail-fast 退出，不静默降级
    logger.error('托盘创建失败，退出', { error: String(e) })
    app.quit()
    return
  }

  const appRoot = app.getAppPath()
  registryCtx = createRegistryContext(appRoot)

  companion = new CompanionRegistry(
    appRoot,
    { workerDir: path.join(__dirname) },
    {
      onStatus: (status) => {
        // 广播全部窗口（workspace 消费自己的 error 横幅；launcher 作失效信号重拉 companion-list）
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send(IPC.companionStatus, status)
        }
      },
      // 托盘生命周期：打开 workspace 窗 → 隐藏 launcher；关闭最后一个 workspace 窗 → 回显 launcher
      onWorkspaceOpened: () => hideLauncher(),
      onWorkspaceClosed: () => {
        if (companion !== null && !companion.hasOpenWindow()) showLauncher()
      }
    }
  )

  /* ----------------------- 项目（manager 页，主进程注册表） ----------------------- */

  handle(IPC.projectReadMeta, (payload: unknown) => {
    if (!isPathRefPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:read-meta 载荷形状非法')
    const meta = readProjectMeta(payload.path)
    return meta === null ? null : projectMetaDto(meta)
  })
  handle(IPC.projectCreate, (payload: unknown): Promise<ProjectCreateOutcome> => {
    if (!isProjectCreatePayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:create 载荷形状非法')
    if (registryCtx === null) throw new ServiceError('E_INTERNAL', 'registry 未初始化')
    return payload.mode === 'register'
      ? registerExistingProject(registryCtx, {
          name: payload.name,
          description: payload.description ?? null,
          dir: payload.dir,
          injectPlugin: payload.injectPlugin,
          mcpAuth: payload.mcpAuth
        }).then(projectCreateDto)
      : createProjectFromTemplate(registryCtx, {
          name: payload.name,
          description: payload.description ?? null,
          targetPath: payload.dir,
          template: payload.mode === 'template' ? payload.template : 'empty',
          mcpAuth: payload.mcpAuth
        }).then(projectCreateDto)
  })
  handle(IPC.projectUpdate, (payload: unknown) => {
    if (!isProjectUpdatePayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:update 载荷形状非法')
    const patch: { name?: string; description?: string | null; mcpAuth?: ProjectMetaDto['mcpAuth'] } = {}
    if (payload.name !== undefined) patch.name = payload.name
    if (payload.description !== undefined) patch.description = payload.description
    if (payload.mcpAuth !== undefined) patch.mcpAuth = payload.mcpAuth
    return projectMetaDto(updateProjectMeta(payload.path, patch))
  })
  handle(IPC.projectPrecheck, (payload: unknown) => {
    if (!isPathRefPayload(payload)) throw new ServiceError('E_PROJECT_BAD_PAYLOAD', 'project:precheck 载荷形状非法')
    if (registryCtx === null) throw new ServiceError('E_INTERNAL', 'registry 未初始化')
    return precheckRegisterDir(registryCtx, payload.path)
  })

  /* ----------------------- 应用（窗口流转） ----------------------- */

  handle(IPC.appLaunchProject, async (payload: unknown) => {
    if (!isLaunchProjectPayload(payload)) throw new ServiceError('E_APP_BAD_PAYLOAD', 'app:launch-project 载荷形状非法')
    if (companion === null) throw new ServiceError('E_INTERNAL', 'companion 未初始化')
    const meta = readProjectMeta(payload.path)
    if (meta === null) throw new ServiceError('E_PROJECT_INVALID', `项目未登记（缺 .anfogame/project.json）: ${payload.path}`)
    // 鉴权模式在 spawn 期定档（改设置下次启动生效）：解析点 = main/mcp-auth.ts
    const mcpAuth = resolveMcpAuth(meta.mcpAuth ?? null)
    await companion.launch({ projectId: meta.id, projectPath: meta.path, projectName: meta.name, mode: payload.mode, mcpAuth })
    return projectMetaDto(meta)
  })
  handle(IPC.appStopProject, (payload: unknown) => {
    if (!isPathRefPayload(payload)) throw new ServiceError('E_APP_BAD_PAYLOAD', 'app:stop-project 载荷形状非法')
    if (companion === null) throw new ServiceError('E_INTERNAL', 'companion 未初始化')
    const meta = readProjectMeta(payload.path)
    if (meta === null) throw new ServiceError('E_PROJECT_INVALID', `项目未登记（缺 .anfogame/project.json）: ${payload.path}`)
    companion.stop(meta.id)
    return null
  })
  handle(IPC.appCompanionList, () => companion?.listInfo() ?? [])
  handleWithSender(IPC.appCompanionStatusOf, (_payload, event) => {
    // 状态查询 best-effort：sender 非 workspace 窗 / 配套未建 → null（不抛业务错误）
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win === null) return null
    return companion?.statusOfWindow(win) ?? null
  })

  handle(IPC.dialogPickDirectory, (payload: unknown) => {
    if (!isDialogPickDirectoryPayload(payload)) {
      throw new ServiceError('E_DIALOG_BAD_PAYLOAD', 'dialog:pick-directory 载荷形状非法')
    }
    return pickDirectory(payload.title, payload.defaultPath)
  })

  /* ----------------------- workspace 级通道（按 sender 窗口路由） ----------------------- */

  handleWithSender(IPC.chatSend, (payload, event) => {
    if (!isChatSendPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:send 载荷形状非法')
    return sessionOf(event).chat.send(payload.text, payload.connectorId, payload.modelId, payload.images)
  })
  handleWithSender(IPC.chatAbort, (payload, event) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:abort 载荷形状非法')
    sessionOf(event).chat.abort(payload.threadId)
    return null
  })
  handleWithSender(IPC.chatThreadsList, (_payload, event) => sessionOf(event).chat.listThreads())
  handleWithSender(IPC.chatThreadsNew, (payload, event) => {
    if (!isThreadCreatePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:new 载荷形状非法')
    const title = payload?.title !== undefined && payload.title !== '' ? payload.title : undefined
    return sessionOf(event).chat.newThread(title)
  })
  handleWithSender(IPC.chatThreadsArchive, (payload, event) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:archive 载荷形状非法')
    return sessionOf(event).chat.archiveThread(payload.threadId)
  })
  handleWithSender(IPC.chatThreadsSelect, (payload, event) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:select 载荷形状非法')
    return sessionOf(event).chat.selectThread(payload.threadId)
  })
  handleWithSender(IPC.chatThreadsDelete, (payload, event) => {
    if (!isThreadRefPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:threads:delete 载荷形状非法')
    return sessionOf(event).chat.deleteThread(payload.threadId)
  })
  handleWithSender(IPC.chatMcpServers, (_payload, event) => sessionOf(event).chat.mcpServerViews())
  handleWithSender(IPC.chatSkills, (_payload, event) => sessionOf(event).chat.skillViews())
  handleWithSender(IPC.chatMcpConfigGet, (payload, event) => {
    if (!isMcpConfigGetPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:mcp-config:get 载荷形状非法')
    return sessionOf(event).chat.getMcpConfig(payload.layer)
  })
  handleWithSender(IPC.chatMcpServerSave, (payload, event) => {
    if (!isMcpServerSavePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:mcp-server:save 载荷形状非法')
    return sessionOf(event).chat.saveMcpServer(payload.layer, payload.name, payload.entry)
  })
  handleWithSender(IPC.chatMcpServerDelete, (payload, event) => {
    if (!isMcpServerDeletePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:mcp-server:delete 载荷形状非法')
    return sessionOf(event).chat.deleteMcpServer(payload.layer, payload.name)
  })
  handleWithSender(IPC.chatAgentReload, (_payload, event) => {
    sessionOf(event).chat.reloadAgent()
    return null
  })
  handleWithSender(IPC.chatProvidersList, (_payload, event) => sessionOf(event).chat.providerViews())
  handleWithSender(IPC.chatConnectorsList, (_payload, event) => sessionOf(event).chat.connectorViews())
  handleWithSender(IPC.chatConnectorSave, (payload, event) => {
    if (!isConnectorSavePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:connector:save 载荷形状非法')
    return sessionOf(event).chat.saveConnector(payload)
  })
  handleWithSender(IPC.chatConnectorDelete, (payload, event) => {
    if (!isConnectorIdPayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:connector:delete 载荷形状非法')
    return sessionOf(event).chat.deleteConnector(payload.id)
  })
  handleWithSender(IPC.chatConnectorTest, (payload, event) => {
    if (!isConnectorSavePayload(payload)) throw new ServiceError('E_CHAT_BAD_PAYLOAD', 'chat:connector:test 载荷形状非法')
    return sessionOf(event).chat.testConnector(payload)
  })
  handleWithSender(IPC.embed, (payload, event) => {
    if (!isEmbedPayload(payload)) throw new ServiceError('E_EMBED_BAD_PAYLOAD', 'shell:embed 载荷形状非法')
    const autoEmbed = (process.env.ANFOGAME_AUTO_EMBED || '1') !== '0'
    if (!autoEmbed) throw new ServiceError('E_EMBED_DISABLED', '自动收编已禁用（ANFOGAME_AUTO_EMBED=0）')
    const session = sessionOf(event)
    const { embedder } = session.ensureEmbed()
    // 场景预览载荷 → project-scene 臂（projectPath 仍以 session 为单点解析）；缺省 = 现有实机试玩
    const target: PlayTarget =
      payload.scenePath !== undefined
        ? { kind: 'project-scene', projectPath: session.projectPath, scenePath: payload.scenePath }
        : session.playTarget
    return embedder.embed(target)
  })
  handleWithSender(IPC.release, (_payload, event) => {
    const session = sessionOf(event)
    const { embedder } = session.ensureEmbed()
    embedder.release()
    return null
  })
  handleWithSender(IPC.fsTree, (_payload, event) => {
    const session = sessionOf(event)
    // 树装载即确保 watch 在位（懒建；变更合并去抖后按窗推送 fs-changed）
    session.ensureFsWatch()
    return readProjectTree(session.projectPath)
  })
  handleWithSender(IPC.fsRead, (payload, event) => {
    if (!isFsReadPayload(payload)) throw new ServiceError('E_FS_BAD_PAYLOAD', 'fs:read 载荷形状非法')
    const session = sessionOf(event)
    // 路径监禁单点在 readProjectFile（root = 本窗项目目录，与 fs:tree 同源）
    return readProjectFile(session.projectPath, payload.path)
  })

  // 跟随矩形上报流：传输端时序门（streamId+seq 单调，乱序/重放丢弃）——按 sender 路由到所属会话
  ipcMain.on(IPC.stageRect, (event, payload: unknown) => {
    try {
      const { embedder, gate } = sessionOf(event).ensureEmbed()
      const rect = gate.accept(payload)
      if (rect === null) {
        logger.warn('stageRect payload rejected（形状非法或时序过期）')
        return
      }
      embedder.setStageRect(rect)
    } catch {
      // 非 workspace 窗或配套未就绪的 stageRect：静默丢弃（launcher 不应发送）
    }
  })

  logger.info('shell ready（manager 页）')
})

app.on('window-all-closed', () => {
  // 常驻托盘：窗口全部关闭也不退出（仅托盘「退出」/ before-quit 真正退出）。
  // 无窗可显时用户经托盘双击/菜单唤回 launcher。
})
app.on('before-quit', () => {
  // 真正退出：置 quitting 让 launcher 的 close→hide 拦截让位；
  // 各 workspace 窗随 quit 关闭并经 closed 处理器 dispose（幂等）。
  markQuitting()
  companion?.disposeAll()
})
