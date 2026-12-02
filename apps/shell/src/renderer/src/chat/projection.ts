/**
 * chat 折叠状态机（renderer 自有消息模型）：ChatEvent 流 → ChatMessage[]。
 * 纯函数（直接操作传入状态，Vue reactive 由调用方持有）；协议违约一律抛错暴露，不静默吞。
 * vitest 锁定（tests/chat-projection.test.ts）。
 */

import type { ChatEvent, ChatImagePart, ChatMessage, ChatMessagePart, ChatProjection, ChatToolCallPart } from '../../../shared/ipc'

let seq = 0

function nextId(prefix: string): string {
  seq += 1
  return `${prefix}-${seq}`
}

export function createChatProjection(): ChatProjection {
  return { messages: [], isRunning: false, lastError: null, currentAssistantId: null }
}

/**
 * 切回「在途 run」的会话时重建 run 容器（附加续流模式）：
 * run 前半段内容已随切走时的投影丢弃，此处只保证后续事件流可合法折叠；
 * run 结束后由快照回填完整历史（useStageChat 在 run-finished 后重拉）。
 */
export function beginLiveRun(state: ChatProjection): void {
  if (state.isRunning) return
  state.isRunning = true
  const msg: ChatMessage = { id: nextId('assistant'), role: 'assistant', parts: [] }
  state.currentAssistantId = msg.id
  state.messages.push(msg)
}

/**
 * 用户消息不经事件流（main 不回显），由发送路径直接 append；images = 附件缩略
 * （发送路径用 objectURL/dataUrl 预览源，run 终态快照回填后由 dataUrl 替换）。
 */
export function appendUserMessage(state: ChatProjection, text: string, images?: readonly ChatImagePart[]): void {
  const parts: ChatMessagePart[] = []
  if (text !== '') parts.push({ type: 'text', text })
  for (const img of images ?? []) {
    parts.push({
      type: 'image',
      dataUrl: img.dataUrl,
      mediaType: img.mediaType,
      ...(img.name !== undefined ? { name: img.name } : {})
    })
  }
  state.messages.push({ id: nextId('user'), role: 'user', parts })
}

function stableArgs(args: unknown): string {
  try {
    return JSON.stringify(args) ?? ''
  } catch {
    return String(args)
  }
}

function requireCurrentAssistant(state: ChatProjection, evType: string): ChatMessage {
  if (!state.isRunning || state.currentAssistantId === null) {
    throw new Error(`事件流违约：${evType} 在 run 之外到达`)
  }
  const msg = state.messages.find((m) => m.id === state.currentAssistantId)
  if (!msg) throw new Error(`事件流违约：当前 assistant 消息丢失（${state.currentAssistantId}）`)
  return msg
}

function isToolCallPart(p: ChatMessagePart): p is ChatToolCallPart {
  return p.type === 'tool-call'
}

/** 折叠单个事件；非法事件序列（IPC 协议违约）抛错，由订阅方上报。 */
export function applyChatEvent(state: ChatProjection, ev: ChatEvent): void {
  switch (ev.type) {
    case 'run-started': {
      if (state.isRunning) throw new Error('事件流违约：run-started 在 run 进行中到达')
      state.isRunning = true
      state.lastError = null
      const msg: ChatMessage = { id: nextId('assistant'), role: 'assistant', parts: [] }
      state.currentAssistantId = msg.id
      state.messages.push(msg)
      return
    }
    case 'reasoning-delta': {
      const msg = requireCurrentAssistant(state, 'reasoning-delta')
      const last = msg.parts[msg.parts.length - 1]
      // 思考可分段出现（M3 工具调用前后各一段）：尾随 reasoning part 累积，否则新开一段
      if (last !== undefined && last.type === 'reasoning') last.text += ev.text
      else msg.parts.push({ type: 'reasoning', text: ev.text })
      return
    }
    case 'text-delta': {
      const msg = requireCurrentAssistant(state, 'text-delta')
      const last = msg.parts[msg.parts.length - 1]
      if (last !== undefined && last.type === 'text') last.text += ev.text
      else msg.parts.push({ type: 'text', text: ev.text })
      return
    }
    case 'tool-call': {
      const msg = requireCurrentAssistant(state, 'tool-call')
      if (msg.parts.some((p) => isToolCallPart(p) && p.toolCallId === ev.toolCallId)) {
        throw new Error(`事件流违约：toolCallId 重复（${ev.toolCallId}）`)
      }
      msg.parts.push({
        type: 'tool-call',
        toolCallId: ev.toolCallId,
        toolName: ev.toolName,
        argsText: stableArgs(ev.input),
        output: undefined,
        isError: false,
        running: true
      })
      return
    }
    case 'tool-result': {
      const msg = requireCurrentAssistant(state, 'tool-result')
      const part = msg.parts.find((p): p is ChatToolCallPart => p.type === 'tool-call' && p.toolCallId === ev.toolCallId)
      if (!part) throw new Error(`事件流违约：tool-result 先于 tool-call（${ev.toolCallId}）`)
      part.output = ev.output
      part.isError = ev.isError
      part.running = false
      return
    }
    case 'run-finished': {
      if (!state.isRunning) throw new Error('事件流违约：run-finished 在无 run 时到达')
      state.isRunning = false
      state.currentAssistantId = null
      if (ev.status === 'error') state.lastError = ev.errorMessage ?? 'run 失败（无错误信息）'
      return
    }
  }
}
