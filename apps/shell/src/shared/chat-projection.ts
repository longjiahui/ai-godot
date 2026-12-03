/**
 * chat 折叠状态机（共享模块）：ChatEvent 流 → ChatMessage[]。
 * main / renderer 共用同一实现（SSOT）：renderer 折叠实时事件流为舞台投影；
 * main 以同一状态机维护在途 run 的活投影（runState.live），会话装载时并入快照投影返回，
 * 刷新/切会话后活内容完整恢复且后续事件合法续流。协议违约一律抛错暴露，不静默吞。
 * 纯函数（直接操作传入状态，Vue reactive 由调用方持有）；vitest 锁定（tests/chat-projection.test.ts）。
 */

import type { ChatEvent, ChatImagePart, ChatMessage, ChatMessagePart, ChatProjection, ChatToolCallPart } from './ipc'

let seq = 0

function nextId(prefix: string): string {
  seq += 1
  return `${prefix}-${seq}`
}

export function createChatProjection(): ChatProjection {
  return { messages: [], isRunning: false, toolPreparing: false, lastError: null, currentAssistantId: null }
}

/**
 * 装载含在途 run 的会话后重对齐续流状态（幂等）：
 * isRunning=true 且 currentAssistantId 对齐装载结果中尾部 assistant 消息（main 活投影消息
 * 已并入装载结果——刷新/切会话恢复的活内容继续在此累积）；装载结果无 assistant 消息
 * （main 活投影降级丢失的兜底）→ 追加空 run 容器，保证后续事件合法落位不违约。
 */
export function resumeLiveRun(state: ChatProjection): void {
  state.isRunning = true
  let last: ChatMessage | undefined
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i]
    if (m !== undefined && m.role === 'assistant') {
      last = m
      break
    }
  }
  if (last !== undefined) {
    state.currentAssistantId = last.id
    return
  }
  const msg: ChatMessage = { id: nextId('assistant'), role: 'assistant', parts: [] }
  state.currentAssistantId = msg.id
  state.messages.push(msg)
}

/**
 * 用户消息不经事件流（main 不回显），由发送路径直接 append；images = 附件缩略
 * （发送路径用 objectURL/dataUrl 预览源，run 终态快照回填后由 dataUrl 替换；
 * main 活投影路径传归一化 dataUrl，装载恢复即为渲染终态）。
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
      state.toolPreparing = false
      state.lastError = null
      const msg: ChatMessage = { id: nextId('assistant'), role: 'assistant', parts: [] }
      state.currentAssistantId = msg.id
      state.messages.push(msg)
      return
    }
    case 'tool-call-preparing': {
      // 模型正在流式生成工具入参（SDK tool-call-delta 投影，无负载纯信号）：瞬态置位，
      // 不进 messages（快照装载天然无残留）。重复置位幂等（IPC 边沿抑制在 main emit 单点）。
      requireCurrentAssistant(state, 'tool-call-preparing')
      state.toolPreparing = true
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
      state.toolPreparing = false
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
      state.toolPreparing = false
      state.currentAssistantId = null
      if (ev.status === 'error') state.lastError = ev.errorMessage ?? 'run 失败（无错误信息）'
      return
    }
  }
}
