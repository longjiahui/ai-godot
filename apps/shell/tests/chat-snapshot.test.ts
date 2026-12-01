/**
 * 快照投影测试（M3）：AgentMessage 快照 → ChatMessage 投影。
 * 覆盖：text 合并、tool-call+result 合并、无 result 的 running 态、isError 透传、
 * reasoning/tool 角色忽略、结构守卫违约 fail-fast。
 */

import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '@cline/agents'
import { extractSnapshotMessages, projectSnapshotMessages, SnapshotFormatError } from '../src/main/chat/snapshot'

function msg(role: AgentMessage['role'], content: AgentMessage['content'], id = `m-${Math.random().toString(36).slice(2)}`): AgentMessage {
  return { id, role, content, createdAt: 0 }
}

describe('extractSnapshotMessages（结构守卫）', () => {
  it('null/undefined → 空数组', () => {
    expect(extractSnapshotMessages(null)).toEqual([])
    expect(extractSnapshotMessages(undefined)).toEqual([])
  })

  it('合法快照 → 消息数组原样通过', () => {
    const snapshot = { messages: [msg('user', [{ type: 'text', text: 'hi' }])] }
    expect(extractSnapshotMessages(snapshot)).toHaveLength(1)
  })

  it('缺 messages / 非数组 / 消息缺字段 → fail-fast', () => {
    expect(() => extractSnapshotMessages({})).toThrow(SnapshotFormatError)
    expect(() => extractSnapshotMessages({ messages: 'x' })).toThrow(SnapshotFormatError)
    expect(() => extractSnapshotMessages({ messages: [{ id: 'a', role: 'user' }] })).toThrow(SnapshotFormatError)
    expect(() => extractSnapshotMessages({ messages: [42] })).toThrow(SnapshotFormatError)
  })
})

describe('projectSnapshotMessages（投影）', () => {
  it('user/assistant 文本投影；相邻 text 合并', () => {
    const out = projectSnapshotMessages([
      msg('user', [{ type: 'text', text: '建一个' }]),
      msg('assistant', [{ type: 'text', text: '好的，' }, { type: 'text', text: '开始。' }])
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: '建一个' }] })
    expect(out[1]!.parts).toEqual([{ type: 'text', text: '好的，开始。' }])
  })

  it('tool-call 与同消息 tool-result 合并；isError 透传', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [
        { type: 'text', text: '查一下' },
        { type: 'tool-call', toolCallId: 't1', toolName: 'project_list', input: {} },
        { type: 'tool-result', toolCallId: 't1', toolName: 'project_list', output: { projects: [] }, isError: false }
      ])
    ])
    expect(out[0]!.parts).toHaveLength(2)
    const tool = out[0]!.parts[1]
    expect(tool).toMatchObject({ type: 'tool-call', toolCallId: 't1', toolName: 'project_list', running: false, isError: false })
    expect((tool as { output: unknown }).output).toEqual({ projects: [] })
  })

  it('无 tool-result 的 tool-call → running 态；isError 缺省 false', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [{ type: 'tool-call', toolCallId: 't2', toolName: 'test_run', input: { projectId: 'p' } }])
    ])
    expect(out[0]!.parts[0]).toMatchObject({ type: 'tool-call', running: true, isError: false, output: undefined })
  })

  it('错误工具结果 isError=true', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [
        { type: 'tool-call', toolCallId: 't3', toolName: 'test_run', input: {} },
        { type: 'tool-result', toolCallId: 't3', toolName: 'test_run', output: { code: 'E_TEST_FAILED' }, isError: true }
      ])
    ])
    expect(out[0]!.parts[0]).toMatchObject({ running: false, isError: true })
  })

  it('reasoning 投影为思考 part；空文本 / tool 角色忽略；全忽略消息不产出', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [{ type: 'reasoning', text: 'thinking...' }, { type: 'text', text: '' }]),
      msg('tool', [{ type: 'text', text: 'host injected' }])
    ])
    // reasoning 已纳入投影（思考段渲染）；空文本与 tool 角色仍忽略
    expect(out).toHaveLength(1)
    expect(out[0]!.parts).toEqual([{ type: 'reasoning', text: 'thinking...' }])
  })

  it('reasoning 相邻累积；与 text 交错保持顺序', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [
        { type: 'reasoning', text: 'a' },
        { type: 'reasoning', text: 'b' },
        { type: 'text', text: '正文' },
        { type: 'reasoning', text: '复盘' }
      ])
    ])
    expect(out[0]!.parts.map((p) => p.type)).toEqual(['reasoning', 'text', 'reasoning'])
    expect(out[0]!.parts[0]).toEqual({ type: 'reasoning', text: 'ab' })
  })

  it('完整往返：快照投影与空快照', () => {
    const snapshot = extractSnapshotMessages({
      messages: [
        msg('user', [{ type: 'text', text: 'hi' }], 'u1'),
        msg('assistant', [{ type: 'text', text: 'hello' }], 'a1')
      ]
    })
    const out = projectSnapshotMessages(snapshot)
    expect(out.map((m) => m.id)).toEqual(['u1', 'a1'])
  })
})
