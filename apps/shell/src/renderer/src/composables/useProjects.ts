/**
 * 全局单源数据层（模块级单例）：全局选中项目 → 会话列表 reload → 舞台/预览消费。
 *
 * 状态面：
 * - selectedProjectId：全局选中项目（localStorage 持久，启动恢复时校验存在且未归档后推送 gateway）；
 * - projects：活跃项目列表（ProjectSelectDialog / ProjectSelector / FileManager 消费）；
 * - sessions：选中项目的会话（gateway threads 投影 + 本地 draft 占位）；
 * - runningThreadId：agent run 归属会话（ChatEvent threadId 驱动，侧栏 loader 单源）。
 *
 * 归档语义（全链约定）：UI「归档」= 软删标记 + 列表过滤，不级联；归档当前选中项目 →
 * 选中清空并推送 gateway null（MCP 缺省目标同步失效）。运行中禁止切换会话与项目（fail-fast 前置）。
 */

import { computed, ref } from 'vue'
import type { ProjectCreateOutcome, ProjectCreatePayload, ProjectInfo, ProjectPrecheck, ProjectUpdatePayload } from '../../../shared/ipc'

/** 会话（renderer 投影）：gateway thread + 本地 draft 占位。 */
export interface Session {
  id: string
  projectId: string
  title: string
  /** draft = 占位会话：首条消息转正，切走即清理（数据上「不存在」） */
  draft?: boolean
}

/** 业务错误（信封 c≠0）：结构化分流，message 仅展示。 */
export class ShellError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ShellError'
  }
}

/** 信封解包（信任边界）：c≠0 抛 ShellError。 */
export async function callShell<T>(p: Promise<{ c: 0; data: T } | { c: string; data: null; message: string }>): Promise<T> {
  const env = await p
  if (env.c === 0) return env.data
  throw new ShellError(env.c, env.message)
}

const SELECTED_PROJECT_KEY = 'anfogame.selectedProjectId'
const THEME_KEY = 'anfogame.theme'

/** 首条消息截断标题（≤24 字符）。 */
export function titleFromText(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length <= 24 ? (compact === '' ? '新会话' : compact) : `${compact.slice(0, 24)}…`
}

function isShellError(e: unknown): e is ShellError {
  return e instanceof ShellError
}

/** 模块级单例：App / Selector / Sidebar / Stage / Preview 共享同一份状态。 */
const projects = ref<ProjectInfo[]>([])
const sessions = ref<Session[]>([])
const selectedProjectId = ref<string | null>(null)
const selectedSessionId = ref<string | null>(null)
const runningThreadId = ref<string | null>(null)
const loadingProjects = ref(false)
const loadingSessions = ref(false)
/** 最近一次操作的业务错误（横幅/结构化展示；下一次成功操作清空）。 */
const lastError = ref<ShellError | null>(null)

function persistSelected(id: string | null): void {
  if (id === null) localStorage.removeItem(SELECTED_PROJECT_KEY)
  else localStorage.setItem(SELECTED_PROJECT_KEY, id)
}

export function useProjects() {
  const selectedProject = computed(() => projects.value.find((p) => p.id === selectedProjectId.value) ?? null)
  const selectedSession = computed(() => sessions.value.find((s) => s.id === selectedSessionId.value) ?? null)
  /** 运行中禁止切换（切换目标 ≠ 当前运行会话即阻断；含项目级切换的入口守卫）。 */
  const switchBlocked = computed(() => runningThreadId.value !== null)

  /* ----------------------------- 项目 ----------------------------- */

  async function loadProjects(): Promise<void> {
    loadingProjects.value = true
    try {
      projects.value = await callShell(window.shell.projectList())
      lastError.value = null
    } catch (e) {
      if (isShellError(e)) lastError.value = e
      throw e
    } finally {
      loadingProjects.value = false
    }
  }

  /** 全局切换项目（null = 清除）：推送 gateway（MCP 缺省目标）→ 重载会话 → 选中回落首个。 */
  async function selectProject(id: string | null): Promise<void> {
    const effective = await callShell(window.shell.projectSelect(id))
    selectedProjectId.value = effective
    persistSelected(effective)
    selectedSessionId.value = null
    await loadSessions()
    lastError.value = null
  }

  async function createProject(payload: ProjectCreatePayload): Promise<ProjectCreateOutcome> {
    const outcome = await callShell(window.shell.projectCreate(payload))
    await loadProjects()
    return outcome
  }

  async function updateProject(payload: ProjectUpdatePayload): Promise<ProjectInfo> {
    const updated = await callShell(window.shell.projectUpdate(payload))
    await loadProjects()
    return updated
  }

  /** 归档项目（软删，不级联）；归档当前选中 → 选中清空 + gateway 推送 null。 */
  async function archiveProject(id: string): Promise<void> {
    await callShell(window.shell.projectArchive(id))
    if (id === selectedProjectId.value) {
      selectedProjectId.value = null
      selectedSessionId.value = null
      persistSelected(null)
      await callShell(window.shell.projectSelect(null))
      await loadSessions()
    }
    await loadProjects()
    lastError.value = null
  }

  async function precheckRegisterDir(dir: string): Promise<ProjectPrecheck> {
    return callShell(window.shell.projectRegisterPrecheck(dir))
  }

  /* ----------------------------- 会话 ----------------------------- */

  async function loadSessions(): Promise<void> {
    const projectId = selectedProjectId.value
    if (projectId === null) {
      sessions.value = []
      return
    }
    loadingSessions.value = true
    try {
      const threads = await callShell(window.shell.chatThreadsList(projectId))
      // draft 占位与真实列表合并（draft 是本地态，gateway 上不存在）
      const drafts = sessions.value.filter((s) => s.draft && s.projectId === projectId)
      sessions.value = [
        ...threads.map((t) => ({ id: t.id, projectId: t.projectId, title: t.title })),
        ...drafts
      ]
      // 选中回落：选中会话不在当前项目列表 → 首个
      if (!sessions.value.some((s) => s.id === selectedSessionId.value)) {
        selectedSessionId.value = sessions.value[0]?.id ?? null
      }
      lastError.value = null
    } catch (e) {
      if (isShellError(e)) lastError.value = e
      throw e
    } finally {
      loadingSessions.value = false
    }
  }

  /**
   * 切换会话：运行中阻断；切走真实会话时清理 draft（发过消息才转正保留）。
   * 返回 false = 被运行态阻断（UI 提示）。
   */
  function selectSession(id: string): boolean {
    if (switchBlocked.value && id !== selectedSessionId.value) return false
    sessions.value = sessions.value.filter((s) => !s.draft || s.id === id)
    selectedSessionId.value = id
    return true
  }

  /** 新建占位会话（当前项目）：单占位语义，立即选中。无选中项目返回 null。 */
  function createDraftSession(): Session | null {
    const projectId = selectedProjectId.value
    if (projectId === null) return null
    sessions.value = sessions.value.filter((s) => !(s.draft && s.projectId === projectId))
    const session: Session = { id: `draft-${Date.now().toString(36)}`, projectId, title: '新会话', draft: true }
    sessions.value.push(session)
    selectedSessionId.value = session.id
    return session
  }

  /** draft 转正：thread 已落库，占位替换为真实会话并保持选中。 */
  function promoteDraft(thread: { id: string; projectId: string; title: string }): void {
    const draftIndex = sessions.value.findIndex((s) => s.draft && s.projectId === thread.projectId)
    const real: Session = { id: thread.id, projectId: thread.projectId, title: thread.title }
    if (draftIndex >= 0) sessions.value.splice(draftIndex, 1, real)
    else sessions.value.unshift(real)
    selectedSessionId.value = thread.id
  }

  /** 归档会话（软删）：运行中拒绝由 main fail-fast；此处前置阻断当前运行会话。 */
  async function archiveSession(id: string): Promise<void> {
    if (runningThreadId.value === id) {
      throw new ShellError('E_CHAT_RUNNING', '会话运行中，请先停止再归档')
    }
    await callShell(window.shell.chatThreadsArchive(id))
    sessions.value = sessions.value.filter((s) => s.id !== id)
    if (!sessions.value.some((s) => s.id === selectedSessionId.value)) {
      selectedSessionId.value = sessions.value[0]?.id ?? null
    }
    lastError.value = null
  }

  /** 首条消息后自动改写占位标题（≤24 字符；本地点名 + IPC 持久化）。 */
  async function renameSession(threadId: string, title: string): Promise<void> {
    await callShell(window.shell.chatThreadsRename(threadId, title))
    const session = sessions.value.find((s) => s.id === threadId)
    if (session !== undefined) session.title = title
  }

  /* ----------------------------- 初始化 ----------------------------- */

  /** 壳启动装配：装载项目 → 恢复持久选中（存在且未归档才推送 gateway）→ 装载会话。 */
  async function init(): Promise<void> {
    await loadProjects()
    const stored = localStorage.getItem(SELECTED_PROJECT_KEY)
    const restored = stored !== null && projects.value.some((p) => p.id === stored) ? stored : null
    if (restored !== null) await selectProject(restored)
    else await loadSessions()
  }

  return {
    projects,
    sessions,
    selectedProjectId,
    selectedProject,
    selectedSessionId,
    selectedSession,
    runningThreadId,
    switchBlocked,
    loadingProjects,
    loadingSessions,
    lastError,
    loadProjects,
    loadSessions,
    selectProject,
    selectSession,
    createProject,
    updateProject,
    archiveProject,
    precheckRegisterDir,
    createDraftSession,
    promoteDraft,
    archiveSession,
    renameSession,
    init
  }
}

/** 主题持久化（暗色 class 挂 documentElement；ProjectsSidebar 约定沿用）。 */
export function useTheme() {
  const isDark = ref(localStorage.getItem(THEME_KEY) !== 'light')
  document.documentElement.classList.toggle('dark', isDark.value)
  function toggleTheme(): void {
    isDark.value = !isDark.value
    document.documentElement.classList.toggle('dark', isDark.value)
    localStorage.setItem(THEME_KEY, isDark.value ? 'dark' : 'light')
  }
  return { isDark, toggleTheme }
}
