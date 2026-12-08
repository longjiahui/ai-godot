/**
 * 项目配套会话（main 单点）：每项目一套配套
 * （gateway sidecar + 自动 editor_start 常驻 + ChatService + EmbedController 实机收编）。
 * 形态两态：window = 绑 workspace 窗；silent = 静默（无窗，launcher「静默启动」原地拉起，
 * 行内地址/token 信息块消费；「打开窗口」= attachWindow 挂窗升级，配套不重启）。
 * 生命周期分叉：launcher「停止」/ 应用退出 → dispose 恒成立；关 workspace 窗按起源分叉——
 * window 起源 = 关窗即停（现行不变式），silent 起源 = 关窗仅脱钩（配套继续，「打开窗口」常驻）。
 * dispose = gateway kill 连带编辑器树、收编 Godot 按 PID 终止（R6）。
 * 端口由壳按实例分配（多项目并行隔离）；重复启动同项目 = 聚焦已有窗 / 静默原样返回。
 * IPC 路由：chat/embed 类通道按 sender 窗口定位所属会话（index.ts）。
 */

import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { ServiceError } from './errors'
import { logger } from './logger'
import { IPC, companionAddresses, type CompanionRuntimeInfo, type CompanionStatus, type FsChangedEvent, type LaunchMode, type McpAuthMode } from '../shared/ipc'
import { createWindow } from './window'
import { GatewayManager } from './gateway/manager'
import { ChatService } from './chat/chat-service'
import { createSafeStorageCipher } from './chat/apikey-cipher'
import { EmbedController, type PlayTarget } from './win32/embed'
import { RectScheduler } from './win32/rect-scheduler'
import { createStageRectGate, type StageRectGate } from './win32/stage-gate'
import { resolveGodotPaths, launchGodotProject, type GodotLaunchOptions, type GodotPaths } from './godot/launcher'
import { startProjectFsWatch, type ProjectFsWatch } from './fs/watch'

/** 端口对分配（HTTP/WS 各自独立探测空闲；范围避开常用服务段）。 */
const PORT_RANGE_HTTP: Readonly<[number, number]> = [8100, 8199]
const PORT_RANGE_WS: Readonly<[number, number]> = [9500, 9599]

async function findFreePort(preferred: number, range: Readonly<[number, number]>): Promise<number> {
  const tryBind = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const srv = createServer()
      srv.once('error', () => resolve(false))
      srv.once('listening', () => {
        srv.close(() => resolve(true))
      })
      srv.listen(port, '127.0.0.1')
    })
  if (await tryBind(preferred)) return preferred
  for (let p = range[0]; p <= range[1]; p++) {
    if (await tryBind(p)) return p
  }
  throw new ServiceError('E_PORT_OCCUPIED', `无空闲端口（探测范围 ${String(range[0])}-${String(range[1])}）`)
}

export interface CompanionSession {
  projectId: string
  projectPath: string
  projectName: string
  window: BrowserWindow | null
  /** workspace 窗是否已开（false = 静默运行；main 单源，listInfo 投影用） */
  windowOpen: boolean
  /** 关窗语义：silent 起源 = 关窗仅脱钩（配套继续，「打开窗口」常驻）；window 起源 = 关窗即停（现行不变式） */
  detachOnClose: boolean
  /** 本实例分配的端口对（companionAddresses 投影源） */
  httpPort: number
  wsPort: number
  /** 本实例的 MCP 面鉴权模式（spawn 期定档；运行中恒为该值——改设置下次启动生效） */
  mcpAuth: McpAuthMode
  gateway: GatewayManager
  /** 本窗 chat（会话/事件流按窗隔离；agent 工具作用域 = 本窗项目配套） */
  chat: ChatService
  /** 配套当前状态（main 单源；广播与刷新重播都从这里取，避免两份事实） */
  status: Omit<CompanionStatus, 'projectId'>
  /** 实机试玩目标（恒本窗项目） */
  playTarget: PlayTarget
  /** 已懒建的 embedder（未建时 null；geometry 重放等只读消费禁止走 ensureEmbed 侧效应） */
  peekEmbedder(): EmbedController | null
  /** 实机收编（懒建：首个 embed invoke 时创建 rect worker 与跟随链） */
  ensureEmbed(): { embedder: EmbedController; gate: StageRectGate }
  /** 项目文件树 watch（懒建：首个 fs:tree 调用时创建；变更合并去抖后按窗推送 fs-changed） */
  ensureFsWatch(): void
  /** 释放（workspace 关闭/退出时调用；幂等） */
  dispose(): void
}

export interface CompanionEvents {
  /** 配套状态推送（IPC app:companion-status，广播全部窗口） */
  onStatus(status: CompanionStatus): void
  /** workspace 窗已开（新建/挂窗升级）——托盘生命周期钩子：隐藏 launcher。 */
  onWorkspaceOpened(projectId: string): void
  /** workspace 窗已关——托盘生命周期钩子：关闭最后一个窗时回显 launcher（由 index 侧判空）。 */
  onWorkspaceClosed(projectId: string): void
}

export interface LaunchInput {
  projectId: string
  projectPath: string
  projectName: string
  /** window = 确保配套 + 确保 workspace 窗；silent = 只确保配套（静默启动） */
  mode: LaunchMode
  /** MCP 面鉴权模式（spawn 期定档：解析点 = main/mcp-auth.ts；改设置下次启动生效） */
  mcpAuth: McpAuthMode
}

export interface CompanionDeps {
  /** rect-worker 产物目录（out/main，RectScheduler FFI worker 入口） */
  workerDir: string
}

export class CompanionRegistry {
  private readonly sessions = new Map<string, CompanionSession>()
  private readonly godotPaths: GodotPaths

  constructor(
    private readonly appRoot: string,
    private readonly deps: CompanionDeps,
    private readonly events: CompanionEvents
  ) {
    this.godotPaths = resolveGodotPaths(appRoot)
  }

  /** 全部运行中配套的运行信息（app:companion-list 数据源；launcher 运行信息块投影）。 */
  listInfo(): CompanionRuntimeInfo[] {
    return [...this.sessions.values()].map((s) => {
      const info = s.gateway.info()
      return {
        projectId: s.projectId,
        gateway: s.status.gateway,
        editor: s.status.editor,
        detail: s.status.detail,
        windowOpen: s.windowOpen,
        detachOnClose: s.detachOnClose,
        addresses: companionAddresses(s.httpPort, s.wsPort),
        token: info.token,
        mcpAuth: s.mcpAuth
      }
    })
  }

  /**
   * 停止项目配套（launcher 停止按钮单点）：窗开 → close（closed 处理器按起源分叉，await 收敛）；
   * 无窗 → 直接 dispose。返回时会话必已移除（renderer 紧随的 companion-list 重拉不再见运行态）。
   * 竞态兜底：close 3s 未完成（渲染/系统阻塞）→ 直接 dispose 收敛（dispose 链幂等）；
   * 静默起源关窗仅脱钩时，末尾的 dispose 检查兜底完成终止。
   */
  async stop(projectId: string): Promise<void> {
    const session = this.sessions.get(projectId)
    if (session === undefined) {
      throw new ServiceError('E_APP_NOT_RUNNING', `项目配套未运行: ${projectId}`)
    }
    const win = session.window
    if (win !== null && !win.isDestroyed()) {
      const closed = new Promise<void>((resolve) => win.once('closed', resolve))
      win.close()
      await Promise.race([closed, new Promise<void>((resolve) => setTimeout(resolve, 3_000))])
    }
    if (this.sessions.get(projectId) === session) session.dispose()
  }

  /** 按 BrowserWindow 定位所属会话（chat/embed 类 IPC 的路由锚点；非 workspace 窗返回 null）。 */
  byWindow(win: BrowserWindow): CompanionSession | undefined {
    for (const session of this.sessions.values()) {
      if (session.window === win) return session
    }
    return undefined
  }

  /**
   * 读取某窗口所属配套的当前状态（workspace 窗刷新/重载后的重播数据源）。
   * main 是状态的唯一事实源：renderer 重载后丢的是本地投影，这里回填真实值。
   */
  statusOfWindow(win: BrowserWindow): CompanionStatus | null {
    const session = this.byWindow(win)
    if (session === undefined) return null
    return { projectId: session.projectId, ...session.status }
  }

  get(projectId: string): CompanionSession | undefined {
    return this.sessions.get(projectId)
  }

  /** 是否仍有任一 workspace 窗开着（托盘：关闭最后一个窗时回显 launcher 的判定）。 */
  hasOpenWindow(): boolean {
    for (const session of this.sessions.values()) {
      if (session.windowOpen) return true
    }
    return false
  }

  /**
   * 启动项目配套：分配端口 → spawn gateway（boot env 绑定项目）→（mode=window 时）建 workspace 窗 →
   * 自动 editor_start 常驻（后台，状态经 onStatus 推送；失败不阻塞 UI，状态显 error 可停止后重试）。
   * 已有会话：窗开 = 聚焦（任意 mode）；无窗（静默）= mode=window 挂窗升级（配套不重启），mode=silent 原样返回。
   */
  async launch(input: LaunchInput): Promise<BrowserWindow | null> {
    const existing = this.sessions.get(input.projectId)
    if (existing !== undefined) {
      if (existing.window === null) {
        // 静默会话挂窗升级：正常启动不得误杀已运行的 gateway/editor（原 dispose 重建分支已移除）
        if (input.mode === 'window') return this.attachWindow(input.projectId)
        return null
      }
      // 聚焦已有窗（同项目两套 gateway/编辑器无意义且端口/DB 冲突）
      if (existing.window.isMinimized()) existing.window.restore()
      existing.window.focus()
      return existing.window
    }

    const httpPort = await findFreePort(PORT_RANGE_HTTP[0], PORT_RANGE_HTTP)
    const wsPort = await findFreePort(PORT_RANGE_WS[0], PORT_RANGE_WS)
    logger.info('companion launching', { projectId: input.projectId, httpPort, wsPort, mode: input.mode })

    const gateway = new GatewayManager({
      appRoot: this.appRoot,
      dbPath: path.join(input.projectPath, '.anfogame', 'gateway.db'),
      httpPort,
      wsPort,
      projectId: input.projectId,
      projectPath: input.projectPath,
      mcpAuth: input.mcpAuth
    })
    const godotPaths = this.godotPaths

    const status: CompanionSession['status'] = { gateway: 'starting', editor: 'starting', detail: null }
    const emit = (): void => this.events.onStatus({ projectId: input.projectId, ...status })

    let embedder: EmbedController | null = null
    let gate: StageRectGate | null = null
    let fsWatch: ProjectFsWatch | null = null

    const session: CompanionSession = {
      projectId: input.projectId,
      projectPath: input.projectPath,
      projectName: input.projectName,
      window: null,
      windowOpen: false,
      detachOnClose: input.mode === 'silent',
      httpPort,
      wsPort,
      mcpAuth: input.mcpAuth,
      gateway,
      status,
      chat: new ChatService(
        // ANFOGAME_USER_DIR = chat 全局面根隔离杠杆（活体冒烟脚本注入临时目录，防污染用户
        // ~/.anfogame/connectors.json 与激活态；缺省 = os.homedir()，产品行为不变）
        { gateway, projectPath: input.projectPath, apiKeyCipher: createSafeStorageCipher(), homeDir: process.env.ANFOGAME_USER_DIR || undefined },
        (ev) => {
          if (session.window !== null && !session.window.isDestroyed()) {
            session.window.webContents.send(IPC.chatEvents, ev)
          }
        }
      ),
      playTarget: { kind: 'project', projectPath: input.projectPath },
      peekEmbedder: () => embedder,
      ensureEmbed: () => {
        if (embedder === null || gate === null) {
          const winAtCreate = session.window
          if (winAtCreate === null) throw new ServiceError('E_INTERNAL', 'embed 前窗口未就绪')
          gate = createStageRectGate()
          embedder = new EmbedController({
            win: winAtCreate,
            launch: (parentHwnd, target) => {
              // target 由 embed handler 组装（projectPath 单点在 session）；project-scene 臂转发
              // scenePath 注入位置参数——漏转发会静默退化成整项目直跑（场景预览契约失效）
              const opts: GodotLaunchOptions = { embedParentHwnd: parentHwnd }
              if (target.kind === 'project-scene') opts.scenePath = target.scenePath
              return launchGodotProject(godotPaths, input.projectPath, opts)
            },
            rects: new RectScheduler(this.deps.workerDir, {
              onRecovered: () => embedder?.reapplyRect()
            }),
            onEvent: (ev) => {
              if (session.window !== null && !session.window.isDestroyed()) {
                session.window.webContents.send(IPC.events, ev)
              }
            }
          })
          logger.info('embed controller created', { projectId: input.projectId })
        }
        return { embedder, gate }
      },
      ensureFsWatch: () => {
        if (fsWatch === null) {
          try {
            fsWatch = startProjectFsWatch(input.projectPath, () => {
              if (session.window !== null && !session.window.isDestroyed()) {
                session.window.webContents.send(IPC.fsEvents, { type: 'fs-changed' } satisfies FsChangedEvent)
              }
            })
            logger.info('fs watch created', { projectId: input.projectId })
          } catch (e) {
            // 监听创建失败不阻断文件树装载：树冻结 + 手动刷新兜底，下次 fs:tree 调用重试
            logger.warn('fs watch create failed（手动刷新兜底）', { projectId: input.projectId, error: String(e) })
          }
        }
      },
      dispose: () => {
        if (this.sessions.get(input.projectId) === session) this.sessions.delete(input.projectId)
        fsWatch?.close()
        fsWatch = null
        embedder?.dispose()
        gate = null
        session.chat.dispose()
        gateway.dispose()
        logger.info('companion disposed', { projectId: input.projectId })
      }
    }

    this.sessions.set(input.projectId, session)
    emit()
    if (input.mode === 'window') this.bindWindow(session)

    // 配套启动（后台）：gateway 就绪 → editor_start 常驻；失败不阻塞 workspace，状态显 error
    void gateway
      .ensure()
      .then(async (client) => {
        status.gateway = 'ready'
        emit()
        try {
          await client.callToolStrict('editor_start', {})
          status.editor = 'ready'
          emit()
          logger.info('companion editor ready', { projectId: input.projectId })
        } catch (e) {
          const detail = e instanceof ServiceError ? `${e.code}: ${e.message}` : String(e)
          logger.error('companion editor autostart failed', { projectId: input.projectId, detail })
          status.editor = 'error'
          status.detail = detail
          emit()
        }
      })
      .catch((e: unknown) => {
        const detail = e instanceof ServiceError ? `${e.code}: ${e.message}` : String(e)
        logger.error('companion gateway failed', { projectId: input.projectId, detail })
        status.gateway = 'error'
        status.editor = 'error'
        status.detail = detail
        emit()
      })

    return session.window
  }

  /**
   * workspace 窗绑定（launch window 模式与静默挂窗升级共用单点）。closed 分叉：
   * 窗起源 → dispose（关窗恒停不变式）；静默起源 → 仅脱钩（配套继续，「打开窗口」常驻可再挂窗）。
   * 两分支都广播状态作失效信号——launcher 重拉 companion-list（关窗不经 launcher invoke，无其他刷新触发点）。
   */
  private bindWindow(session: CompanionSession): BrowserWindow {
    const win = createWindow('workspace', { projectId: session.projectId })
    session.window = win
    session.windowOpen = true
    this.events.onWorkspaceOpened(session.projectId)
    win.on('closed', () => {
      if (session.window === win) {
        session.window = null
        session.windowOpen = false
      }
      if (session.detachOnClose) {
        logger.info('companion window detached（静默会话脱钩，配套继续）', { projectId: session.projectId })
      } else {
        session.dispose()
      }
      this.events.onWorkspaceClosed(session.projectId)
      this.events.onStatus({ projectId: session.projectId, ...session.status })
    })
    // 窗口几何变化 → 收编矩形重放（embedder 未懒建时 peek 为 null，不触发懒建侧效应）
    const onGeom = (): void => session.peekEmbedder()?.reapplyRect()
    win.on('resize', onGeom)
    win.on('move', onGeom)
    return win
  }

  /** 静默会话挂窗升级：为已运行配套补建并绑定 workspace 窗（配套不重启；已有窗 = 聚焦）。 */
  attachWindow(projectId: string): BrowserWindow {
    const session = this.sessions.get(projectId)
    if (session === undefined) {
      throw new ServiceError('E_APP_NOT_RUNNING', `项目配套未运行，无法打开 workspace 窗: ${projectId}`)
    }
    if (session.window !== null && !session.window.isDestroyed()) {
      if (session.window.isMinimized()) session.window.restore()
      session.window.focus()
      return session.window
    }
    logger.info('companion attach window', { projectId })
    return this.bindWindow(session)
  }

  /** 退出全部配套（manager 关闭 = 应用退出；各窗 closed 处理器也会各自 dispose，幂等）。 */
  disposeAll(): void {
    for (const session of [...this.sessions.values()]) session.dispose()
  }
}
