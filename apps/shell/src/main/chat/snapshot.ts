/**
 * agent 快照 → renderer 消息投影（纯函数，零 electron 依赖，vitest 锁定）。
 * 消息历史 SSOT = gateway SQLite 的 AgentMessage 快照；UI 恢复从它派生，
 * 与事件投影（applyChatEvent）产出同一目标模型（ChatMessage）。
 * 覆盖面与事件投影一致：text + reasoning + tool-call（并入 tool-result）；image/file/media 忽略。
 */

import type { AgentMessage } from '@cline/agents'
import type { ChatMessage, ChatMessagePart, ChatToolCallPart } from '../../shared/ipc'

function stableArgs(args: unknown): string {
  try {
    return JSON.stringify(args) ?? ''
  } catch {
    return String(args)
  }
}

export class SnapshotFormatError extends Error {}

/** 结构守卫：快照 JSON → AgentMessage[]（逐条浅校验，违约 fail-fast 不静默）。 */
export function extractSnapshotMessages(snapshot: unknown): AgentMessage[] {
  if (snapshot === null || snapshot === undefined) return []
  if (typeof snapshot !== 'object' || !('messages' in snapshot)) {
    throw new SnapshotFormatError('快照缺 messages 字段')
  }
  const arr = (snapshot as { messages: unknown })['messages']
  if (!Array.isArray(arr)) throw new SnapshotFormatError('快照 messages 不是数组')
  return arr.map((m, i) => {
    if (typeof m !== 'object' || m === null) throw new SnapshotFormatError(`快照消息 #${String(i)} 不是对象`)
    const rec = m as Record<string, unknown>
    if (typeof rec['id'] !== 'string' || typeof rec['role'] !== 'string' || !Array.isArray(rec['content'])) {
      throw new SnapshotFormatError(`快照消息 #${String(i)} 缺 id/role/content`)
    }
    return m as AgentMessage
  })
}

export function projectSnapshotMessages(messages: readonly AgentMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    // role=tool（宿主注入类）不直接渲染
    if (m.role !== 'user' && m.role !== 'assistant') continue
    // 先收集本消息内全部 tool-result（与 tool-call 同消息或相邻消息合并）
    const results = new Map<string, { output: unknown; isError: boolean }>()
    for (const p of m.content) {
      if (p.type === 'tool-result') results.set(p.toolCallId, { output: p.output, isError: p.isError === true })
    }
    const parts: ChatMessagePart[] = []
    for (const p of m.content) {
      if (p.type === 'text') {
        if (p.text === '') continue
        const last = parts[parts.length - 1]
        if (last !== undefined && last.type === 'text') last.text += p.text
        else parts.push({ type: 'text', text: p.text })
      } else if (p.type === 'reasoning') {
        if (p.text === '') continue
        const last = parts[parts.length - 1]
        if (last !== undefined && last.type === 'reasoning') last.text += p.text
        else parts.push({ type: 'reasoning', text: p.text })
      } else if (p.type === 'tool-call') {
        const result = results.get(p.toolCallId)
        const part: ChatToolCallPart = {
          type: 'tool-call',
          toolCallId: p.toolCallId,
          toolName: p.toolName,
          argsText: stableArgs(p.input),
          output: result === undefined ? undefined : result.output,
          isError: result !== undefined && result.isError,
          running: result === undefined
        }
        parts.push(part)
      }
      // image / file / media / tool-result：不投影（result 已并入 tool-call 展示）
    }
    if (parts.length > 0) out.push({ id: m.id, role: m.role, parts })
  }
  return out
}
