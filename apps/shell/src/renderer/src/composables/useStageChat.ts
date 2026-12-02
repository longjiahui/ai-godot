/**
 * 舞台会话线程（真实接线）：模块级单例 runtime，composer（StagePromptInput）与
 * 消息渲染器（StageMessages）共享同一线程。复用 chat/ 隔离层与 vitest 锁定的
 * 投影状态机；agent 事件经 IPC chat:events 订阅，按 threadId 分流。
 *
 * 分流规则：run-started / run-finished 更新侧栏运行指示（runningThreadId，全局单源）；
 * 其余事件只在 threadId === 当前真实会话时进舞台投影（运行中禁止切换会话/项目，
 * 故运行期舞台线程恒定；draft 转正先建 thread 再 send，事件流不丢）。
 *
 * 图片附件（composer 暂存区）：附件状态也是模块级单源（与 onNew 共享；发送路径消费后清空）。
 * - 文件选择/拖拽：File → webUtils.getPathForFile 取绝对路径（main 读盘；嗅探权威校验在 main）；
 *   剪贴板 File 无路径 → FileReader 转 dataUrl 走 dataUrl 型载荷。
 * - renderer 前置校验镜像 main 规则（CHAT_IMAGE_LIMITS 共源；类型/单图编码限额/数量），
 *   main 侧域校验仍是权威信任边界（双保险）。
 * - previewUrl 恒为 objectURL（渲染源；本地 append 的消息引用它，run 终态快照回填后由
 *   dataUrl 替换）；objectURL 在投影重置点（切会话 / loadHistory 回填成功）统一回收。
 */
import { reactive, ref, watch } from 'vue'
import type { ChatImageMime, ChatSendImage, ChatEvent } from '../../../shared/ipc'
import { CHAT_IMAGE_LIMITS } from '../../../shared/ipc'
import { applyChatEvent, appendUserMessage, beginLiveRun, createChatProjection } from '@/chat/projection'
import { buildAuiConfig, createChatRuntime } from '@/chat/runtime'
import { ShellError, callShell } from '@/lib/shell'
import { useWorkspace } from '@/composables/useWorkspace'
import { useConnectors } from '@/composables/useConnectors'

const state = reactive(createChatProjection())
const sendError = ref<ShellError | null>(null)

/**
 * draft 转正跳过标志：onNew 首条消息路径里 promoteDraft 引起 selectedSession.id 变化，
 * watch 会误判为「切换会话」而重置投影——刚 append 的首条用户消息会被清空，直到 run 终态
 * 快照回填才恢复。转正是同一逻辑会话的身份替换（投影连续），watch 消费本标志后跳过重置。
 */
let skipNextReset = false

const { selectedSession, runningThreadId, promoteDraft, loadSessions } = useWorkspace()
/** 发送连接+模型来源（模型选择器单源；发送时生效——载荷带 connectorId+modelId，main 按次解析装配）。 */
const { selectedPair } = useConnectors()

/* ----------------------------- 图片附件（composer 暂存区，模块单源） ----------------------------- */

/** composer 附件视图形态：previewUrl（objectURL 预览源）+ send（IPC 载荷形态）。 */
export interface StageAttachment {
  key: string
  name: string
  mediaType: ChatImageMime
  /** 预览源（objectURL；生命周期见文件头注释） */
  previewUrl: string
  /** chat:send 载荷附件（path 型 = 本地文件；dataUrl 型 = 粘贴/剪贴板） */
  send: ChatSendImage
}

const attachments = ref<StageAttachment[]>([])
const attachError = ref<string | null>(null)
/** 已创建 objectURL 追踪（投影重置点统一回收）。 */
const objectUrls = new Set<string>()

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

/** objectURL 全量回收（投影重置点：切会话清空 / loadHistory 快照回填替换消息之后）。 */
function revokeAllObjectUrls(): void {
  for (const url of objectUrls) URL.revokeObjectURL(url)
  objectUrls.clear()
}

/**
 * 附件入口（文件选择/拖拽/粘贴共用）：前置校验（数量/类型/大小，镜像 main 规则）→
 * 取路径（webUtils；剪贴板 File 无路径回落 dataUrl）→ 入暂存区。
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
    let send: ChatSendImage
    try {
      const path = window.shell.getPathForFile(file)
      if (path === '') throw new Error('empty path')
      send = { path, mediaType, name: file.name }
    } catch {
      // 剪贴板/截图 File 无文件系统路径 → dataUrl 型载荷
      const dataUrl = await readFileAsDataUrl(file)
      if (dataUrl === '') {
        attachError.value = `「${file.name}」读取失败`
        return false
      }
      send = { dataUrl, mediaType, name: file.name }
    }
    const previewUrl = URL.createObjectURL(file)
    objectUrls.add(previewUrl)
    attachSeq += 1
    attachments.value.push({ key: `att-${attachSeq}`, name: file.name, mediaType, previewUrl, send })
  }
  return true
}

/** 移除附件（发送前暂存区）；objectURL 立即回收（无消息引用）。 */
function removeAttachment(key: string): void {
  const idx = attachments.value.findIndex((a) => a.key === key)
  if (idx < 0) return
  const [removed] = attachments.value.splice(idx, 1)
  if (removed !== undefined && objectUrls.has(removed.previewUrl)) {
    objectUrls.delete(removed.previewUrl)
    URL.revokeObjectURL(removed.previewUrl)
  }
}

/* ----------------------------- 事件流与运行时 ----------------------------- */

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
      // 本地 append（附件缩略用 previewUrl；run 终态 loadHistory 回填后由 dataUrl 替换）
      appendUserMessage(
        state,
        text,
        sending.map((a) => ({ type: 'image' as const, dataUrl: a.previewUrl, mediaType: a.mediaType, name: a.name }))
      )
      // 附件消费（与文本 append 同语义：发送即清空；后续错误经 sendError 展示，消息留在舞台）
      attachments.value = []
      attachError.value = null
      sync()
      await callShell(
        window.shell.chatSend(text, pair.connectorId, pair.modelId, sending.length > 0 ? sending.map((a) => a.send) : undefined)
      )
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
    // draft 转正（onNew 首条消息路径）：身份替换不重置投影（见 skipNextReset 声明处注释）
    if (skipNextReset) {
      skipNextReset = false
      sync()
      return
    }
    Object.assign(state, createChatProjection())
    sendError.value = null
    // 投影重置：本地消息（可能引用 objectURL）已丢弃 → 回收全部追踪 URL
    revokeAllObjectUrls()
    attachments.value = []
    attachError.value = null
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
    // 快照回填替换全部本地消息 → objectURL 引用消失，统一回收
    revokeAllObjectUrls()
    sync()
  } catch (e) {
    sendError.value = e instanceof ShellError ? e : new ShellError('E_CHAT_SELECT_FAILED', String(e))
    sync()
  }
}

export function useStageChat() {
  return { state, config, sendError, attachments, attachError, addFiles, removeAttachment }
}
