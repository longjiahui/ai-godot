/**
 * main 侧投影测试：Cline SDK 事件 → IPC ChatEvent（v1 覆盖面与违约 fail-fast）。
 */
import { describe, expect, it } from 'vitest'
import type { AgentRuntimeEvent, AgentMessage } from '@cline/agents'
import { projectAgentEvent } from '../src/main/chat/events'

/** 最小 fixture 构造：只携带投影函数消费的字段。 */
function ev(partial: Record<string, unknown>): AgentRuntimeEvent {
  return partial as unknown as AgentRuntimeEvent
}

function msg(partial: Record<string, unknown>): AgentMessage {
  return partial as unknown as AgentMessage
}

describe('projectAgentEvent', () => {
  it('run-started → run-started', () => {
    expect(projectAgentEvent(ev({ type: 'run-started' }))).toEqual({ type: 'run-started' })
  })

  it('assistant-text-delta → text-delta（携带增量）', () => {
    expect(projectAgentEvent(ev({ type: 'assistant-text-delta', text: '你好', accumulatedText: '你好', iteration: 1 }))).toEqual({
      type: 'text-delta',
      text: '你好'
    })
  })

  it('tool-started → tool-call（id/名称/入参）', () => {
    expect(
      projectAgentEvent(ev({ type: 'tool-started', iteration: 1, toolCall: { type: 'tool-call', toolCallId: 'c1', toolName: 'echo', input: { text: 'x' } } }))
    ).toEqual({ type: 'tool-call', toolCallId: 'c1', toolName: 'echo', input: { text: 'x' } })
  })

  it('tool-finished → tool-result（从 message.content 提取输出）', () => {
    const message = msg({
      id: 'm1',
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'echo', output: { echoed: 'x' }, isError: false }],
      createdAt: 0
    })
    expect(
      projectAgentEvent(ev({ type: 'tool-finished', iteration: 1, toolCall: { type: 'tool-call', toolCallId: 'c1', toolName: 'echo', input: {} }, message }))
    ).toEqual({ type: 'tool-result', toolCallId: 'c1', output: { echoed: 'x' }, isError: false })
  })

  it('tool-finished 缺 result part → 抛错（SDK 协议违约 fail-fast）', () => {
    const message = msg({ id: 'm1', role: 'tool', content: [], createdAt: 0 })
    expect(() =>
      projectAgentEvent(ev({ type: 'tool-finished', iteration: 1, toolCall: { type: 'tool-call', toolCallId: 'c1', toolName: 'echo', input: {} }, message }))
    ).toThrow(/tool-result part/)
  })

  it('run-finished completed → completed + outputText', () => {
    const result = { status: 'completed', outputText: 'done', error: undefined }
    expect(projectAgentEvent(ev({ type: 'run-finished', result }))).toEqual({
      type: 'run-finished',
      status: 'completed',
      outputText: 'done',
      errorMessage: null
    })
  })

  it('run-finished aborted → aborted', () => {
    const result = { status: 'aborted', outputText: '', error: undefined }
    expect(projectAgentEvent(ev({ type: 'run-finished', result }))).toMatchObject({ status: 'aborted' })
  })

  it('run-failed → error 终态（携带错误消息）', () => {
    expect(projectAgentEvent(ev({ type: 'run-failed', error: new Error('boom') }))).toEqual({
      type: 'run-finished',
      status: 'error',
      outputText: '',
      errorMessage: 'boom'
    })
  })

  it('未知终态 → 抛错（不静默归类）', () => {
    const result = { status: 'mystery-state', outputText: '', error: undefined }
    expect(() => projectAgentEvent(ev({ type: 'run-finished', result }))).toThrow(/未知的 agent run 终态/)
  })

  it('v1 不消费的事件 → null（不发送）', () => {
    for (const type of ['message-added', 'turn-started', 'turn-finished', 'assistant-reasoning-delta', 'tool-updated', 'usage-updated']) {
      expect(projectAgentEvent(ev({ type }))).toBeNull()
    }
  })
})
