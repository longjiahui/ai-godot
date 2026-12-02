/**
 * renderer 折叠状态机测试：ChatEvent 流 → 自有消息模型（含违约 fail-fast 行为）。
 * threadId 是每事件的必带字段（ChatService emit 单点附加）；本状态机只按事件序列折叠。
 */
import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '../src/shared/ipc'
import { applyChatEvent, appendUserMessage, createChatProjection } from '../src/renderer/src/chat/projection'

const TID = 'thread-1'

function started(): ChatEvent {
  return { type: 'run-started', threadId: TID }
}

describe('applyChatEvent 正常流', () => {
  it('完整 run：text 合并 → tool-call → tool-result → run-finished', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    expect(s.isRunning).toBe(true)
    expect(s.messages).toHaveLength(1)
    expect(s.messages[0]?.role).toBe('assistant')

    applyChatEvent(s, { type: 'text-delta', threadId: TID, text: '你好' })
    applyChatEvent(s, { type: 'text-delta', threadId: TID, text: '，世界' })
    applyChatEvent(s, { type: 'tool-call', threadId: TID, toolCallId: 'c1', toolName: 'echo', input: { text: 'hi' } })
    applyChatEvent(s, { type: 'text-delta', threadId: TID, text: '再补充' })

    const msg = s.messages[0]!
    // text 合并到同一 part；tool part 追加；后续 text 新开 part
    expect(msg.parts.map((p) => p.type)).toEqual(['text', 'tool-call', 'text'])
    expect(msg.parts[0]).toEqual({ type: 'text', text: '你好，世界' })
    const tool = msg.parts[1]
    expect(tool).toMatchObject({ type: 'tool-call', toolCallId: 'c1', toolName: 'echo', running: true, argsText: '{"text":"hi"}' })

    applyChatEvent(s, { type: 'tool-result', threadId: TID, toolCallId: 'c1', output: { echoed: 'hi' }, isError: false })
    expect(tool).toMatchObject({ output: { echoed: 'hi' }, isError: false, running: false })

    applyChatEvent(s, { type: 'run-finished', threadId: TID, status: 'completed', outputText: 'ok', errorMessage: null })
    expect(s.isRunning).toBe(false)
    expect(s.currentAssistantId).toBeNull()
    expect(s.lastError).toBeNull()
  })

  it('reasoning 分段：尾随累积 / 新段新开；与 text 交错保持顺序', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    applyChatEvent(s, { type: 'reasoning-delta', threadId: TID, text: '先想' })
    applyChatEvent(s, { type: 'reasoning-delta', threadId: TID, text: '一下' })
    applyChatEvent(s, { type: 'text-delta', threadId: TID, text: '结论' })
    applyChatEvent(s, { type: 'reasoning-delta', threadId: TID, text: '再验证' })
    applyChatEvent(s, { type: 'text-delta', threadId: TID, text: '定稿' })

    const msg = s.messages[0]!
    expect(msg.parts.map((p) => p.type)).toEqual(['reasoning', 'text', 'reasoning', 'text'])
    expect(msg.parts[0]).toEqual({ type: 'reasoning', text: '先想一下' })
    expect(msg.parts[2]).toEqual({ type: 'reasoning', text: '再验证' })

    applyChatEvent(s, { type: 'run-finished', threadId: TID, status: 'completed', outputText: '定稿', errorMessage: null })
  })

  it('user 消息 append 与 assistant run 互不干扰', () => {
    const s = createChatProjection()
    appendUserMessage(s, '跑测试')
    expect(s.messages[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: '跑测试' }] })
    applyChatEvent(s, started())
    expect(s.messages).toHaveLength(2)
  })

  it('user 消息 append 带图片附件：text 在前、附件顺序保持、字段透传；无图省略 image part', () => {
    const s = createChatProjection()
    appendUserMessage(s, '看这张图', [
      { type: 'image', dataUrl: 'blob:preview-1', mediaType: 'image/png', name: '一.png' },
      { type: 'image', dataUrl: 'data:image/jpeg;base64,BBBB', mediaType: 'image/jpeg' }
    ])
    expect(s.messages[0]!.parts).toEqual([
      { type: 'text', text: '看这张图' },
      { type: 'image', dataUrl: 'blob:preview-1', mediaType: 'image/png', name: '一.png' },
      { type: 'image', dataUrl: 'data:image/jpeg;base64,BBBB', mediaType: 'image/jpeg' }
    ])
    // 空文本 + 有图（契约层允许的纯图消息）：只产出 image parts
    appendUserMessage(s, '', [{ type: 'image', dataUrl: 'blob:preview-2', mediaType: 'image/webp' }])
    expect(s.messages[1]!.parts).toEqual([{ type: 'image', dataUrl: 'blob:preview-2', mediaType: 'image/webp' }])
  })

  it('error 终态写入 lastError；下一轮 run-started 清空', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    applyChatEvent(s, { type: 'run-finished', threadId: TID, status: 'error', outputText: '', errorMessage: 'boom' })
    expect(s.lastError).toBe('boom')
    applyChatEvent(s, started())
    expect(s.lastError).toBeNull()
  })
})

describe('applyChatEvent 协议违约（fail-fast）', () => {
  it('run 外 text-delta 抛错', () => {
    const s = createChatProjection()
    expect(() => applyChatEvent(s, { type: 'text-delta', threadId: TID, text: 'x' })).toThrow(/run 之外/)
  })

  it('run 外 reasoning-delta 抛错', () => {
    const s = createChatProjection()
    expect(() => applyChatEvent(s, { type: 'reasoning-delta', threadId: TID, text: 'x' })).toThrow(/run 之外/)
  })

  it('并发 run-started 抛错', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    expect(() => applyChatEvent(s, started())).toThrow(/run-started 在 run 进行中/)
  })

  it('重复 toolCallId 抛错', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    applyChatEvent(s, { type: 'tool-call', threadId: TID, toolCallId: 'c1', toolName: 'echo', input: {} })
    expect(() => applyChatEvent(s, { type: 'tool-call', threadId: TID, toolCallId: 'c1', toolName: 'echo', input: {} })).toThrow(/toolCallId 重复/)
  })

  it('tool-result 先于 tool-call 抛错', () => {
    const s = createChatProjection()
    applyChatEvent(s, started())
    expect(() => applyChatEvent(s, { type: 'tool-result', threadId: TID, toolCallId: 'ghost', output: null, isError: false })).toThrow(/先于 tool-call/)
  })

  it('无 run 时 run-finished 抛错', () => {
    const s = createChatProjection()
    expect(() => applyChatEvent(s, { type: 'run-finished', threadId: TID, status: 'completed', outputText: '', errorMessage: null })).toThrow(/无 run/)
  })
})
