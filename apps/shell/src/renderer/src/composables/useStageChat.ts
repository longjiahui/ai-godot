/**
 * 舞台会话线程（真实接线）：模块级单例 runtime，composer（StagePromptInput）与
 * 消息渲染器（StageMessages）共享同一线程。复用 chat/ 隔离层与 vitest 锁定的
 * 投影状态机；agent 事件经 IPC chat:events 订阅，按 threadId 分流。
 *
 * 分流规则：run-started / run-finished 更新侧栏运行指示（runningThreadId，全局单源）；
 * 其余事件只在 threadId === 当前真实会话时进舞台投影（运行中禁止切换会话/项目，
 * 故运行期舞台线程恒定；draft 转正先建 thread 再 send，事件流不丢）。
 */
import { reactive, ref, watch } from 'vue'
import type { ChatEvent } from '../../../shared/ipc'
import { applyChatEvent, appendUserMessage, beginLiveRun, createChatProjection } from '@/chat/projection'
import { buildAuiConfig, createChatRuntime } from '@/chat/runtime'
import { ShellError, callShell } from '@/lib/shell'
import { useWorkspace } from '@/composables/useWorkspace'
import { useConnectors } from '@/composables/useConnectors'

const state = reactive(createChatProjection())
const sendError = ref<ShellError | null>(null)

const { selectedSession, runningThreadId, promoteDraft, loadSessions } = useWorkspace()
/** 发送连接+模型来源（模型选择器单源；发送时生效——载荷带 connectorId+modelId，main 按次解析装配）。 */
const { selectedPair } = useConnectors()

/** 当前真实会话 id（draft 无 thread；事件分流锚点）。 */
function currentThreadId(): string | null {
  const session = selectedSession.value
  return session !== null && !session.draft ? session.id : null
}

function handleEvent(ev: ChatEvent): void {
  // 运行指示（侧栏单源）：run-started 置、run-finished 清（幂等）
  if (ev.type === 'run-started') {
    runningThreadId.value = ev.threadId
  } else if (ev.type === 'run-finished') {
    if (runningThreadId.value === ev.threadId) runningThreadId.value = null
    // 标题落定/列表收敛：main 已在 run 终态对占位标题改名 → 重拉会话列表刷新侧栏
    // （失败已记入 sidebar lastError 横幅，此处不再上抛）
    void loadSessions().catch(() => {})
  }
  // 舞台投影只消费当前会话事件（他会话事件仅驱动侧栏运行态）
  if (ev.threadId !== currentThreadId()) return
  try {
    applyChatEvent(state, ev)
  } catch (e) {
    // IPC 事件流协议违约：结构化展示而不是静默吞
    sendError.value = new ShellError('E_CHAT_EVENT_INVALID', e instanceof Error ? e.message : String(e))
    return
  }
  sync()
  // run 结束：快照已按 run 自身落盘 → 重拉完整历史回填（覆盖切走期间丢弃的中间态）
  if (ev.type === 'run-finished') void loadHistory()
}

/** 订阅 chat 事件流（模块级单次；renderer 单窗口生命周期 = 进程生命周期）。 */
window.shell.onChatEvent(handleEvent)

const { runtime, sync } = createChatRuntime(state, {
  onNew: async (text) => {
    sendError.value = null
    try {
      // draft 转正：首条消息落库建 thread（恒绑定本窗项目）→ 占位替换 → 事件流锚点更新
      const session = selectedSession.value
      if (session !== null && session.draft) {
        const meta = await callShell(window.shell.chatThreadsNew())
        promoteDraft(meta)
      }
      const threadId = currentThreadId()
      if (threadId === null) {
        throw new ShellError('E_CHAT_NO_THREAD', '无当前会话：先新建会话再发送')
      }
      const pair = selectedPair.value
      if (pair === null) {
        throw new ShellError('E_CHAT_NO_CONNECTOR', '未选择模型连接：请在输入区选择，或到 设置 → 连接 新增并启用')
      }
      appendUserMessage(state, text)
      sync()
      await callShell(window.shell.chatSend(text, pair.connectorId, pair.modelId))
    } catch (e) {
      // 发送期业务错误（未开始 run）：内联结构化展示（不进投影状态机——事件流违约守卫）
      sendError.value = e instanceof ShellError ? e : new ShellError('E_CHAT_SEND_FAILED', String(e))
      sync()
    }
  },
  onCancel: async () => {
    // main abort 单点；无进行中 run 为无害 no-op
    await window.shell.chatAbort()
  }
})
const config = buildAuiConfig(runtime)

/**
 * 切换会话 = 重置投影：
 * - 目标为「在途 run」的会话 → 附加续流模式（run 前半段内容随切走丢弃，run 结束后快照回填）；
 * - 其余真实会话 → selectThread 快照投影装载。
 */
watch(
  () => selectedSession.value?.id ?? null,
  (id) => {
    Object.assign(state, createChatProjection())
    sendError.value = null
    if (id !== null && runningThreadId.value === id) {
      beginLiveRun(state)
    } else {
      void loadHistory()
    }
    // 重置立即推送（在途续流与 loadHistory 分支各自还会再 sync）。此前重置后不 sync，
    // draft 分支 loadHistory early-return → adapter 残留上一会话快照，新会话舞台显示旧消息。
    sync()
  }
)

/** 真实会话历史装载：selectThread 返回快照投影消息（与事件投影同一目标模型，整体替换）。 */
async function loadHistory(): Promise<void> {
  const session = selectedSession.value
  if (session === null || session.draft) return
  try {
    const payload = await callShell(window.shell.chatThreadsSelect(session.id))
    state.messages.splice(0, state.messages.length, ...payload.messages)
    sync()
  } catch (e) {
    sendError.value = e instanceof ShellError ? e : new ShellError('E_CHAT_SELECT_FAILED', String(e))
    sync()
  }
}

export function useStageChat() {
  return { state, config, sendError }
}
