/**
 * workspace 数据面（模块级单例）：项目由窗口 query 绑定（不可切换）；
 * 会话列表/选中会话/运行指示的单一事实源。chat/embed 通道按窗路由（main 按 sender 定位配套）。
 * draft 占位会话生命周期：新建 → 首条消息转正（gateway stamp 本窗项目）→ 切走清理。
 */

import { computed, ref } from 'vue'
import type { ChatThreadMeta } from '../../../shared/ipc'
import { CHAT_THREAD_PLACEHOLDER_TITLE } from '../../../shared/title'
import { ShellError, isShellError, callShell } from '@/lib/shell'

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
/** 在途 run 的会话 id 集（多会话并行；单源 = main runState，事件流是权威推面） */
const runningThreadIds = ref<string[]>([])
const loadingSessions = ref(false)
const lastError = ref<{ code: string; message: string } | null>(null)

export function useWorkspace() {
  const selectedSession = computed(() => sessions.value.find((s) => s.id === selectedSessionId.value) ?? null)

  async function loadSessions(): Promise<void> {
    loadingSessions.value = true
    try {
      const payload = await callShell(window.shell.chatThreadsList())
      // 运行指示与 main 单源对齐（刷新/重载后由此恢复在途 run 指示；事件流是权威推面）
      runningThreadIds.value = payload.runningThreadIds
      // draft 占位与真实列表合并（draft 是本地态，gateway 上不存在）
      const drafts = sessions.value.filter((s) => s.draft)
      sessions.value = [
        ...payload.threads.map((t) => ({ id: t.id, projectId: t.projectId, title: t.title })),
        ...drafts
      ]
      // 选中回落：选中会话不在列表 → 首个
      if (!sessions.value.some((s) => s.id === selectedSessionId.value)) {
        selectedSessionId.value = sessions.value[0]?.id ?? null
      }
      lastError.value = null
    } catch (e) {
      // 全量失败可见（不静默）：业务错误用其 code，传输层异常（main rethrow / 网络失败，
      // 普通 Error 无 code）统一归 E_SESSIONS_LOAD——否则列表空载且无横幅，表现为「会话消失」
      lastError.value = {
        code: isShellError(e) ? e.code : 'E_SESSIONS_LOAD',
        message: e instanceof Error ? e.message : String(e)
      }
      throw e
    } finally {
      loadingSessions.value = false
    }
  }

  /**
   * 切换会话：run 进行中也允许（事件按 threadId 分流不串台；切回在途会话以附加模式续流，
   * run 结束后快照回填完整历史）。切走真实会话时清理 draft（发过消息才转正保留）。
   */
  function selectSession(id: string): void {
    sessions.value = sessions.value.filter((s) => !s.draft || s.id === id)
    selectedSessionId.value = id
  }

  /** 新建占位会话（本窗项目）：单占位语义，立即选中。 */
  function createDraftSession(): Session {
    sessions.value = sessions.value.filter((s) => !s.draft)
    const session: Session = { id: `draft-${Date.now().toString(36)}`, projectId: '', title: CHAT_THREAD_PLACEHOLDER_TITLE, draft: true }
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

  /** 归档会话（软删）：仅目标会话运行中拒绝（main 同不变式 fail-fast）；此处前置阻断当前运行会话。 */
  async function archiveSession(id: string): Promise<void> {
    if (runningThreadIds.value.includes(id)) {
      throw new ShellError('E_CHAT_RUNNING', '会话运行中，请先停止再归档')
    }
    await callShell(window.shell.chatThreadsArchive(id))
    sessions.value = sessions.value.filter((s) => s.id !== id)
    if (!sessions.value.some((s) => s.id === selectedSessionId.value)) {
      selectedSessionId.value = sessions.value[0]?.id ?? null
    }
    lastError.value = null
  }

  return {
    sessions,
    selectedSessionId,
    selectedSession,
    runningThreadIds,
    loadingSessions,
    lastError,
    loadSessions,
    selectSession,
    createDraftSession,
    promoteDraft,
    archiveSession
  }
}
