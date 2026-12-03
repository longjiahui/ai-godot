/**
 * 舞台会话线程（真实接线）：模块级单例 runtime，composer（StagePromptInput）与
 * 消息渲染器（StageMessages）共享同一线程。折叠状态机 = shared/chat-projection（main/renderer
 * 共用同一实现：renderer 折叠实时事件流，main 维护在途 run 活投影并在会话装载时并入返回——
 * 刷新/切会话后活内容完整恢复且后续事件合法续流）；agent 事件经 IPC chat:events 订阅，
 * 按 threadId 分流（多会话并行 run 互不串台；run-started/run-finished 更新侧栏运行指示集合，
 * 其余进当前会话舞台投影；draft 转正先建 thread 再 send，事件流不丢）。
 *
 * 图片附件（composer 暂存区）：附件状态也是模块级单源（与 onNew 共享；发送路径消费后清空）。
 * - **预览与载荷统一 dataUrl**（同一字符串零冗余拷贝）：renderer CSP `img-src 'self' data:`
 *   不放行 blob:——objectURL 预览方案实测被拦（blob URL 被策略阻断）；且 renderer 必须
 *   FileReader 读全文件做预览，path 型载荷的「省 renderer 读文件」收益不复存在（main 再读
 *   一遍是双读）——统一 dataUrl 型，main 的嗅探/限额校验对 dataUrl 同样权威（信任边界不放松）。
 *   契约 path 臂保留（IPC 守卫 + main 校验 + 测试锁定；未来大文件路径优化入口），UI 当前不产。
 * - renderer 前置校验镜像 main 规则（CHAT_IMAGE_LIMITS 共源；类型/前缀复核/单图编码限额/数量）
 *   + FileReader 产出前缀与声明 MIME 复核（浏览器按内容嗅探，伪扩展名在此即拦），main 仍权威。
 */
import { reactive, ref, watch } from 'vue'
import type { ChatImageMime, ChatSendImage, ChatEvent } from '../../../shared/ipc'
import { CHAT_IMAGE_LIMITS } from '../../../shared/ipc'
import { applyChatEvent, appendUserMessage, createChatProjection, resumeLiveRun } from '../../../shared/chat-projection'
import { buildAuiConfig, createChatRuntime } from '@/chat/runtime'
import { ShellError, callShell } from '@/lib/shell'
import { useWorkspace } from '@/composables/useWorkspace'
import { useConnectors } from '@/composables/useConnectors'

const state = reactive(createChatProjection())
const sendError = ref<ShellError | null>(null)

const { selectedSession, runningThreadIds, promoteDraft, loadSessions } = useWorkspace()
/** 发送连接+模型来源（模型选择器单源；发送时生效——载荷带 connectorId+modelId，main 按次解析装配）。 */
const { selectedPair } = useConnectors()

/* ----------------------------- 图片附件（composer 暂存区，模块单源） ----------------------------- */

/** composer 附件视图形态：dataUrl = 预览源与 IPC 载荷同串（渲染与发送零冗余；CSP 见文件头）。 */
export interface StageAttachment {
  key: string
  name: string
  mediaType: ChatImageMime
  /** data URL：预览（<img src>）与 chat:send 载荷共用 */
  dataUrl: string
}

const attachments = ref<StageAttachment[]>([])
const attachError = ref<string | null>(null)

let attachSeq = 0

/** 扩展名 → 白名单 MIME（File.type 缺失/非标时兜底；.jpg 归一 image/jpeg）。 */
function mimeOf(file: File): ChatImageMime | null {
  if (file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/gif' || file.type === 'image/webp') {
    return file.type
  }
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : ''
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  return null
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(typeof reader.result === 'string' ? reader.result : ''))
    reader.addEventListener('error', () => reject(reader.error ?? new Error('FileReader 读取失败')))
    reader.readAsDataURL(file)
  })
}

/**
 * 附件入口（文件选择/拖拽/粘贴共用）：前置校验（数量/类型/大小，镜像 main 规则）→
 * FileReader 转 dataUrl（预览 = 载荷）→ 复核产出 MIME 与声明一致（伪扩展名在此即拦）→ 入暂存区。
 * 校验不过返回 false（attachError 已置文案）；单条失败不影响已入列条目。
 */
async function addFiles(files: readonly File[]): Promise<boolean> {
  attachError.value = null
  if (files.length === 0) return true
  if (attachments.value.length + files.length > CHAT_IMAGE_LIMITS.maxCount) {
    attachError.value = `图片附件最多 ${CHAT_IMAGE_LIMITS.maxCount} 张（已有 ${attachments.value.length} 张）`
    return false
  }
  for (const file of files) {
    const mediaType = mimeOf(file)
    if (mediaType === null) {
      attachError.value = `「${file.name}」不是支持的图片格式（仅 PNG/JPEG/GIF/WEBP）`
      return false
    }
    // 编码后字节估算（base64 = ceil(bytes/3)*4；main 以实测值为准）
    const encodedEstimate = Math.ceil(file.size / 3) * 4
    if (encodedEstimate > CHAT_IMAGE_LIMITS.maxEncodedBytes) {
      attachError.value = `「${file.name}」超过大小上限（约 3.7MB 原图），请压缩后重试`
      return false
    }
    const dataUrl = await readFileAsDataUrl(file)
    // FileReader 产出 MIME 由浏览器按内容嗅探：与声明不符 = 伪扩展名，前置拦截（main 同规则复核）
    if (dataUrl === '' || !dataUrl.startsWith(`data:${mediaType};base64,`)) {
      attachError.value = `「${file.name}」实际格式与声明不符（以文件内容为准，main 会再次复核）`
      return false
    }
    attachSeq += 1
    attachments.value.push({ key: `att-${attachSeq}`, name: file.name, mediaType, dataUrl })
  }
  return true
}

/** 移除附件（发送前暂存区）。 */
function removeAttachment(key: string): void {
  const idx = attachments.value.findIndex((a) => a.key === key)
  if (idx >= 0) attachments.value.splice(idx, 1)
}

/* ----------------------------- 事件流与运行时 ----------------------------- */

/**
 * draft 转正跳过标志：onNew 首条消息路径里 promoteDraft 引起 selectedSession.id 变化，
 * watch 会误判为「切换会话」而重置投影——刚 append 的首条用户消息会被清空，直到 run 终态
 * 快照回填才恢复。转正是同一逻辑会话的身份替换（投影连续），watch 消费本标志后跳过重置。
 */
let skipNextReset = false

/** 当前真实会话 id（draft 无 thread；事件分流锚点）。 */
function currentThreadId(): string | null {
  const session = selectedSession.value
  return session !== null && !session.draft ? session.id : null
}

function handleEvent(ev: ChatEvent): void {
  // 运行指示（侧栏单源，多会话并行集合）：run-started 添加、run-finished 移除（幂等）；列表装载亦对齐（useWorkspace）
  if (ev.type === 'run-started') {
    if (!runningThreadIds.value.includes(ev.threadId)) runningThreadIds.value = [...runningThreadIds.value, ev.threadId]
  } else if (ev.type === 'run-finished') {
    runningThreadIds.value = runningThreadIds.value.filter((id) => id !== ev.threadId)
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
  // run 结束：快照已按 run 自身落盘 → 重拉完整历史回填（活投影随 runState 丢弃，快照为最终事实）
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
        skipNextReset = true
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
      const sending = attachments.value
      // 本地 append（附件缩略 = dataUrl，与快照回填后渲染源同形态；main 活投影同链路并入）
      appendUserMessage(
        state,
        text,
        sending.map((a) => ({ type: 'image' as const, dataUrl: a.dataUrl, mediaType: a.mediaType, name: a.name }))
      )
      // 附件消费（与文本 append 同语义：发送即清空；后续错误经 sendError 展示，消息留在舞台）
      attachments.value = []
      attachError.value = null
      sync()
      await callShell(
        window.shell.chatSend(text, pair.connectorId, pair.modelId, sending.length > 0 ? sending.map(toSendImage) : undefined)
      )
    } catch (e) {
      // 发送期业务错误（未开始 run）：内联结构化展示（不进投影状态机——事件流违约守卫）
      sendError.value = e instanceof ShellError ? e : new ShellError('E_CHAT_SEND_FAILED', String(e))
      sync()
    }
  },
  onCancel: async () => {
    // main abort 按 threadId 定向（多会话并行只停当前会话）；draft 无 thread / 无在途 run 均为无害 no-op
    const threadId = currentThreadId()
    if (threadId === null) return
    await window.shell.chatAbort(threadId)
  }
})
const config = buildAuiConfig(runtime)

/** 附件 → chat:send 载荷形态（预览即载荷，dataUrl 直通）。 */
function toSendImage(a: StageAttachment): ChatSendImage {
  return { dataUrl: a.dataUrl, mediaType: a.mediaType, name: a.name }
}

/**
 * 切换会话 = 重置投影 + 重新装载：selectThread 返回快照投影（在途 run 会话已并入 main 活投影），
 * running=true 时经 resumeLiveRun 重对齐续流状态（后续事件在恢复内容上合法累积）。
 */
watch(
  () => selectedSession.value?.id ?? null,
  (id) => {
    // draft 转正（onNew 首条消息路径）：身份替换不重置投影（见 skipNextReset 声明处注释）
    if (skipNextReset) {
      skipNextReset = false
      sync()
      return
    }
    Object.assign(state, createChatProjection())
    sendError.value = null
    attachments.value = []
    attachError.value = null
    if (id !== null) void loadHistory()
    // 重置立即推送（loadHistory 分支还会再 sync）。此前重置后不 sync，
    // draft 分支 loadHistory early-return → adapter 残留上一会话快照，新会话舞台显示旧消息。
    sync()
  }
)

/** 真实会话历史装载：快照投影 + 在途 run 活投影（main 并入返回）；running → resumeLiveRun 续流重对齐。
 *  装载同时恢复上次 run 失败原因（payload.lastError，快照 SSOT）→ 舞台错误横幅跨切会话/刷新可见；
 *  在途 run 时跳过恢复（run-started 已清实时面，陈旧错误不得盖在跑着的 run 上）。 */
async function loadHistory(): Promise<void> {
  const session = selectedSession.value
  if (session === null || session.draft) return
  try {
    const payload = await callShell(window.shell.chatThreadsSelect(session.id))
    state.messages.splice(0, state.messages.length, ...payload.messages)
    if (!payload.running) state.lastError = payload.lastError
    if (payload.running) resumeLiveRun(state)
    sync()
  } catch (e) {
    sendError.value = e instanceof ShellError ? e : new ShellError('E_CHAT_SELECT_FAILED', String(e))
    sync()
  }
}

export function useStageChat() {
  return { state, config, sendError, attachments, attachError, addFiles, removeAttachment }
}
