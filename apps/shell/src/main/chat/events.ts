/**
 * Cline SDK 事件 → IPC ChatEvent 投影（纯函数，零 electron 依赖，vitest 锁定）。
 * v1 覆盖 text delta + tool-call 两类 + run 终态；其余 SDK 事件显式忽略（返回 null，不发送），
 * 忽略清单随 SDK 事件全集演进（0.x 漂移风险，升级须重投影测试）。
 */

import type { AgentRuntimeEvent, AgentMessage } from '@cline/agents'
import type { ProjectedChatEvent, ChatRunStatus } from '../../shared/ipc'

/**
 * run 终态映射。SDK AgentRunResult.status 类型域 = Exclude<AgentRunStatus,'idle'|'running'>
 * = 'completed' | 'aborted' | 'failed'；未知值 fail-fast 抛错（不静默归类）。
 */
export function mapRunStatus(status: string): ChatRunStatus {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'aborted':
      return 'aborted'
    case 'failed':
      return 'error'
    default:
      throw new Error(`未知的 agent run 终态: ${String(status)}`)
  }
}

/** 从 tool-finished 事件的 message 中取该 toolCallId 的 tool-result part 输出。 */
function extractToolOutput(message: AgentMessage, toolCallId: string): { output: unknown; isError: boolean } | null {
  for (const part of message.content) {
    if (part.type === 'tool-result' && part.toolCallId === toolCallId) {
      return { output: part.output, isError: part.isError === true }
    }
  }
  return null
}

/**
 * 单个 SDK 事件 → 0..1 个投影载荷（threadId 由 ChatService emit 单点附加）；null = 无需发送。
 * run 终态（run-finished / run-failed）不投影：终态唯一来源是 ChatService 中 agent.run()
 * 的返回值与异常路径（单源，杜绝双发——0.2.2 实测 SDK 在 run 结束时既发事件又 resolve promise）。
 */
export function projectAgentEvent(ev: AgentRuntimeEvent): ProjectedChatEvent | null {
  switch (ev.type) {
    case 'run-started':
      return { type: 'run-started' }
    case 'assistant-reasoning-delta':
      return { type: 'reasoning-delta', text: ev.text }
    // 模型正在流式生成工具入参（无负载纯信号；IPC 边沿抑制在 ChatService emit 单点）
    case 'tool-call-delta':
      return { type: 'tool-call-preparing' }
    case 'assistant-text-delta':
      return { type: 'text-delta', text: ev.text }
    case 'tool-started':
      return {
        type: 'tool-call',
        toolCallId: ev.toolCall.toolCallId,
        toolName: ev.toolCall.toolName,
        input: ev.toolCall.input
      }
    case 'tool-finished': {
      const found = extractToolOutput(ev.message, ev.toolCall.toolCallId)
      // SDK 契约：tool-finished 必携带对应 result part；缺失是协议违约，fail-fast 暴露。
      if (found === null) throw new Error(`tool-finished 缺少 tool-result part: ${ev.toolCall.toolCallId}`)
      return { type: 'tool-result', toolCallId: ev.toolCall.toolCallId, output: found.output, isError: found.isError }
    }
    default:
      // message-added / turn-started / turn-finished / tool-updated / usage-updated /
      // run-finished / run-failed：不消费（终态单源见函数头注释）。
      return null
  }
}
