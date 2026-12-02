/**
 * 项目配套会话（main 单点）：每个 workspace 窗绑一套配套
 * （gateway sidecar + 自动 editor_start 常驻 + ChatService + EmbedController 实机收编）。
 * 生命周期 = workspace 窗：关闭/退出 → dispose（gateway kill 连带编辑器树、收编 Godot 按 PID 终止，R6）。
 * 端口由壳按实例分配（多项目并行隔离）；重复启动同项目 = 聚焦已有窗。
 * IPC 路由：chat/embed 类通道按 sender 窗口定位所属会话（index.ts）。
 */

import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { ServiceError } from './errors'
import { logger } from './logger'
import { IPC, type CompanionStatus, type FsChangedEvent } from '../shared/ipc'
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
  gateway: GatewayManager
  /** 本窗 chat（会话/事件流按窗隔离；agent 工具作用域 = 本窗项目配套） */
  chat: ChatService
  /** 配套当前状态（main 单源；广播与刷新重播都从这里取，避免两份事实） */
  status: Omit<CompanionStatus, 'projectId'>
  /** 实机试玩目标（恒本窗项目） */
  playTarget: PlayTarget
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
}

export interface LaunchInput {
  projectId: string
  projectPath: string
  projectName: string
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

  /** 当前运行中的项目 id 列表（manager 运行中徽标）。 */
  runningProjectIds(): string[] {
    return [...this.sessions.keys()]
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

  /**
   * 启动项目配套：分配端口 → spawn gateway（boot env 绑定项目）→ 建 workspace 窗 →
   * 自动 editor_start 常驻（后台，状态经 onStatus 推送；失败不阻塞 UI，状态显 error 可关窗重试）。
   */
  async launch(input: LaunchInput, createWorkspaceWindow: (projectId: string) => BrowserWindow): Promise<BrowserWindow> {
    const existing = this.sessions.get(input.projectId)
    if (existing !== undefined) {
      // 聚焦已有窗（同项目两套 gateway/编辑器无意义且端口/DB 冲突）；window 为 null 的残留会话先清理
      if (existing.window === null) {
        existing.dispose()
      } else {
        if (existing.window.isMinimized()) existing.window.restore()
        existing.window.focus()
        return existing.window
      }
    }

    const httpPort = await findFreePort(PORT_RANGE_HTTP[0], PORT_RANGE_HTTP)
    const wsPort = await findFreePort(PORT_RANGE_WS[0], PORT_RANGE_WS)
    logger.info('companion launching', { projectId: input.projectId, httpPort, wsPort })

    const gateway = new GatewayManager({
      appRoot: this.appRoot,
      dbPath: path.join(input.projectPath, '.anfogame', 'gateway.db'),
      httpPort,
      wsPort,
      projectId: input.projectId,
      projectPath: input.projectPath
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

    const win = createWindow('workspace', { projectId: input.projectId })
    session.window = win
    win.on('closed', () => {
      session.dispose()
    })
    // 窗口几何变化 → 收编矩形重放（embedder 未创建时为 no-op）
    const onGeom = (): void => embedder?.reapplyRect()
    win.on('resize', onGeom)
    win.on('move', onGeom)
    this.sessions.set(input.projectId, session)
    emit()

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

    return win
  }

  /** 退出全部配套（manager 关闭 = 应用退出；各窗 closed 处理器也会各自 dispose，幂等）。 */
  disposeAll(): void {
    for (const session of [...this.sessions.values()]) session.dispose()
  }
}
