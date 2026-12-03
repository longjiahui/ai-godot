/**
 * 快照投影测试（M3）：AgentMessage 快照 → ChatMessage 投影。
 * 覆盖：text 合并、tool-call+result 合并、无 result 的 running 态、isError 透传、
 * reasoning/tool 角色忽略、宿主注入 user 消息（displayRole=system）过滤、
 * firstUserTextFromHistory（标题派生跳过宿主注入）、结构守卫违约 fail-fast、
 * snapshotLastError（失败 run 原因提取；成功/中止/缺字段 → null）。
 */

import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '@cline/agents'
import {
  extractSnapshotMessages,
  firstUserTextFromHistory,
  isHostInjectedUserMessage,
  projectSnapshotMessages,
  snapshotLastError,
  SnapshotFormatError
} from '../src/main/chat/snapshot'

function msg(
  role: AgentMessage['role'],
  content: AgentMessage['content'],
  id = `m-${Math.random().toString(36).slice(2)}`,
  metadata?: Record<string, unknown>
): AgentMessage {
  return { id, role, content, createdAt: 0, metadata }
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

  it('tool-result 在相邻 role=tool 消息（真实快照形态）→ 结果并入 tool-call；缺结果恒 running 是历史 bug 不再复现', () => {
    const out = projectSnapshotMessages([
      msg('assistant', [
        { type: 'text', text: '查一下' },
        { type: 'tool-call', toolCallId: 't1', toolName: 'project_list', input: {} },
        { type: 'tool-call', toolCallId: 't2', toolName: 'test_run', input: {} }
      ]),
      msg('tool', [{ type: 'tool-result', toolCallId: 't1', toolName: 'project_list', output: { projects: [] }, isError: false }]),
      msg('tool', [{ type: 'tool-result', toolCallId: 't2', toolName: 'test_run', output: { failed: 1 }, isError: true }])
    ])
    expect(out).toHaveLength(1)
    const [t1, t2] = out[0]!.parts.filter((p) => p.type === 'tool-call')
    expect(t1).toMatchObject({ type: 'tool-call', toolCallId: 't1', running: false, isError: false })
    expect((t1 as { output: unknown }).output).toEqual({ projects: [] })
    expect(t2).toMatchObject({ type: 'tool-call', toolCallId: 't2', running: false, isError: true })
    expect((t2 as { output: unknown }).output).toEqual({ failed: 1 })
  })

  it('视觉连续合并：相邻 assistant「尾工具 ↔ 头工具」并成单条消息（分组不被消息边界切割）；user 消息断开；非工具边界不合并', () => {
    const tool = (id: string): AgentMessage['content'][number] => ({ type: 'tool-call', toolCallId: id, toolName: 'editor_call', input: {} })
    const out = projectSnapshotMessages([
      msg('assistant', [{ type: 'reasoning', text: '想一下' }, tool('a1'), tool('a2')], 'a1'),
      msg('assistant', [tool('b1')], 'a2'),
      msg('assistant', [tool('c1')], 'a3'),
      msg('assistant', [{ type: 'reasoning', text: '再想' }, tool('d1')], 'a4'),
      msg('user', [{ type: 'text', text: '继续' }], 'u1'),
      msg('assistant', [tool('e1')], 'a5'),
      msg('assistant', [{ type: 'text', text: '正文结论' }, tool('f1')], 'a6')
    ])
    // a1+a2+a3 合并为一条（4 个工具一组）；a4 首 reasoning 不并入；u1 断开；a5 尾工具 + a6 首文本不合并
    expect(out.map((m) => m.id)).toEqual(['a1', 'a4', 'u1', 'a5', 'a6'])
    expect(out[0]!.parts.map((p) => p.type)).toEqual(['reasoning', 'tool-call', 'tool-call', 'tool-call', 'tool-call'])
    expect(out[3]!.parts.map((p) => p.type)).toEqual(['tool-call'])
    expect(out[4]!.parts.map((p) => p.type)).toEqual(['text', 'tool-call'])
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

  it('image part 投影：dataUrl/mediaType 透传，name 按 metadata.imageNames 对齐（含文本混排顺序）', () => {
    const out = projectSnapshotMessages([
      msg(
        'user',
        [
          { type: 'text', text: '看这两张图' },
          { type: 'image', image: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
          { type: 'image', image: 'data:image/jpeg;base64,BBBB', mediaType: 'image/jpeg' }
        ],
        'u1',
        { imageNames: ['一.png', '二.jpg'] }
      )
    ])
    expect(out).toHaveLength(1)
    expect(out[0]!.parts).toEqual([
      { type: 'text', text: '看这两张图' },
      { type: 'image', dataUrl: 'data:image/png;base64,AAAA', mediaType: 'image/png', name: '一.png' },
      { type: 'image', dataUrl: 'data:image/jpeg;base64,BBBB', mediaType: 'image/jpeg', name: '二.jpg' }
    ])
  })

  it('image part：imageNames 缺失/短于图数 → name 省略；mediaType 缺失 → dataUrl 前缀解析', () => {
    const out = projectSnapshotMessages([
      msg('user', [
        { type: 'image', image: 'data:image/webp;base64,AAAA' },
        { type: 'image', image: 'data:image/gif;base64,BBBB' }
      ])
    ])
    expect(out[0]!.parts).toEqual([
      { type: 'image', dataUrl: 'data:image/webp;base64,AAAA', mediaType: 'image/webp' },
      { type: 'image', dataUrl: 'data:image/gif;base64,BBBB', mediaType: 'image/gif' }
    ])
    // imageNames 短于图数：仅有名可对齐的携带 name
    const partial = projectSnapshotMessages([
      msg('user', [{ type: 'image', image: 'data:image/png;base64,AAAA', mediaType: 'image/png' }], 'u2', {
        imageNames: ['唯一.png']
      })
    ])
    expect(partial[0]!.parts[0]).toMatchObject({ name: '唯一.png' })
  })

  it('image part 非 string / 空串（异常快照形态）→ 防御跳过不产出', () => {
    const out = projectSnapshotMessages([
      msg('user', [
        { type: 'text', text: '仅文本可见' },
        // 模拟违约快照（image 非 string）：构造侧恒 string，此处只验防御分支
        { type: 'image', image: 12345 as unknown as string, mediaType: 'image/png' },
        { type: 'image', image: '', mediaType: 'image/png' }
      ])
    ])
    expect(out[0]!.parts).toEqual([{ type: 'text', text: '仅文本可见' }])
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

  it('宿主注入 user 消息（displayRole=system）不投影；真实用户与排队用户消息保持可见', () => {
    const out = projectSnapshotMessages([
      msg('user', [{ type: 'text', text: '列出现在所有的工具' }], 'u1'),
      // SDK beforeRun hook 注入（<hook_context> 技能索引）：role=user 但 displayRole=system
      msg('user', [{ type: 'text', text: '<hook_context source="RunStart">\n<available_skills>…' }], 'h1', {
        userRunSpan: 0,
        displayRole: 'system'
      }),
      // SDK run 提醒（如 max-tokens 恢复提示）：同样按 displayRole=system 过滤
      msg('user', [{ type: 'text', text: '[SYSTEM] …' }], 'h2', { userRunSpan: 0, displayRole: 'system' }),
      // SDK 排队真实用户消息（consumePendingUserMessage）：只有 userRunSpan，无 displayRole → 可见
      msg('user', [{ type: 'text', text: '排队消息' }], 'u2', { userRunSpan: 0 }),
      msg('assistant', [{ type: 'text', text: '好的' }], 'a1')
    ])
    expect(out.map((m) => m.id)).toEqual(['u1', 'u2', 'a1'])
  })

  it('displayRole 非 system / metadata 缺失 → 不判为宿主注入', () => {
    expect(isHostInjectedUserMessage(msg('user', [{ type: 'text', text: 'x' }], 'u', { userRunSpan: 0 }))).toBe(false)
    expect(isHostInjectedUserMessage(msg('user', [{ type: 'text', text: 'x' }], 'u', { displayRole: 'status' }))).toBe(false)
    expect(isHostInjectedUserMessage(msg('user', [{ type: 'text', text: 'x' }]))).toBe(false)
    expect(isHostInjectedUserMessage(msg('assistant', [{ type: 'text', text: 'x' }], 'a', { displayRole: 'system' }))).toBe(false)
  })
})

describe('firstUserTextFromHistory（标题派生源）', () => {
  it('跳过宿主注入消息，取首条真实用户的非空 text', () => {
    const text = firstUserTextFromHistory([
      msg('user', [{ type: 'text', text: '<hook_context source="RunStart">…' }], 'h1', { displayRole: 'system' }),
      msg('user', [{ type: 'text', text: '  列出现在所有的工具和技能  ' }], 'u1'),
      msg('assistant', [{ type: 'text', text: '回复' }], 'a1')
    ])
    expect(text).toBe('  列出现在所有的工具和技能  ')
  })

  it('真实用户消息内空 text part 跳过、取后续非空 part；无真实用户文本 → null', () => {
    expect(firstUserTextFromHistory([msg('user', [{ type: 'text', text: '   ' }, { type: 'text', text: '有效' }], 'u1')])).toBe('有效')
    expect(firstUserTextFromHistory([msg('user', [{ type: 'text', text: '<hook_context>…' }], 'h1', { displayRole: 'system' })])).toBe(null)
    expect(firstUserTextFromHistory([])).toBe(null)
  })
})

describe('snapshotLastError（失败 run 原因提取；SDK 实证语义锁定）', () => {
  it('failed + 非空 string lastError → 错误文本（供应商配额等运行期失败）', () => {
    expect(snapshotLastError({ status: 'failed', lastError: '已达到 Token Plan 用量上限 (2056)' })).toBe(
      '已达到 Token Plan 用量上限 (2056)'
    )
  })

  it('成功 run：lastError 键不存在（SDK 成功后清除）→ null；空串/非 string → null', () => {
    expect(snapshotLastError({ status: 'completed' })).toBe(null)
    expect(snapshotLastError({ status: 'failed', lastError: '' })).toBe(null)
    expect(snapshotLastError({ status: 'failed', lastError: 2056 })).toBe(null)
  })

  it('中止 run（status=aborted，用户主动行为）不当错误展示 → null', () => {
    expect(snapshotLastError({ status: 'aborted', lastError: 'user-cancelled' })).toBe(null)
  })

  it('malformed 快照（null / 原始类型 / 缺 status）→ null 不抛', () => {
    expect(snapshotLastError(null)).toBe(null)
    expect(snapshotLastError('str')).toBe(null)
    expect(snapshotLastError({})).toBe(null)
    expect(snapshotLastError({ messages: [] })).toBe(null)
  })
})
