/**
 * workspace 数据面（模块级单例）：项目由窗口 query 绑定（不可切换）；
 * 会话列表/选中会话/运行指示的单一事实源。chat/embed 通道按窗路由（main 按 sender 定位配套）。
 * draft 占位会话生命周期：新建 → 首条消息转正（gateway stamp 本窗项目）→ 切走清理。
 */

import { computed, ref } from 'vue'
import type { ChatThreadMeta } from '../../../shared/ipc'
import { ShellError, callShell, titleFromText } from '@/lib/shell'

/** 会话（renderer 投影）：gateway thread + 本地 draft 占位。 */
export interface Session {
  id: string
  projectId: string
  title: string
  /** draft = 占位会话：首条消息转正，切走即清理（数据上「不存在」） */
  draft?: boolean
}

const sessions = ref<Session[]>([])
const selectedSessionId = ref<string | null>(null)
const runningThreadId = ref<string | null>(null)
const loadingSessions = ref(false)
const lastError = ref<{ code: string; message: string } | null>(null)

export function useWorkspace() {
  const selectedSession = computed(() => sessions.value.find((s) => s.id === selectedSessionId.value) ?? null)
  /** 运行中禁止切换（切换目标 ≠ 当前运行会话即阻断）。 */
  const switchBlocked = computed(() => runningThreadId.value !== null)

  async function loadSessions(): Promise<void> {
    loadingSessions.value = true
    try {
      const threads = await callShell(window.shell.chatThreadsList())
      // draft 占位与真实列表合并（draft 是本地态，gateway 上不存在）
      const drafts = sessions.value.filter((s) => s.draft)
      sessions.value = [
        ...threads.map((t) => ({ id: t.id, projectId: t.projectId, title: t.title })),
        ...drafts
      ]
      // 选中回落：选中会话不在列表 → 首个
      if (!sessions.value.some((s) => s.id === selectedSessionId.value)) {
        selectedSessionId.value = sessions.value[0]?.id ?? null
      }
      lastError.value = null
    } catch (e) {
      if (e instanceof Error && 'code' in e) lastError.value = { code: (e as { code: string }).code, message: e.message }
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

  /** 新建占位会话（本窗项目）：单占位语义，立即选中。 */
  function createDraftSession(): Session {
    sessions.value = sessions.value.filter((s) => !s.draft)
    const session: Session = { id: `draft-${Date.now().toString(36)}`, projectId: '', title: '新会话', draft: true }
    sessions.value.push(session)
    selectedSessionId.value = session.id
    return session
  }

  /** draft 转正：thread 已落库（gateway stamp 本窗项目），占位替换为真实会话并保持选中。 */
  function promoteDraft(thread: ChatThreadMeta): void {
    const draftIndex = sessions.value.findIndex((s) => s.draft)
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

  return {
    sessions,
    selectedSessionId,
    selectedSession,
    runningThreadId,
    switchBlocked,
    loadingSessions,
    lastError,
    loadSessions,
    selectSession,
    createDraftSession,
    promoteDraft,
    archiveSession,
    renameSession,
    titleFromText
  }
}
