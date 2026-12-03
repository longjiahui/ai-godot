/**
 * agent 快照 → renderer 消息投影（纯函数，零 electron 依赖，vitest 锁定）。
 * 消息历史 SSOT = gateway SQLite 的 AgentMessage 快照；UI 恢复从它派生，
 * 与事件投影（applyChatEvent）产出同一目标模型（ChatMessage）。
 * 覆盖面与事件投影一致：text + reasoning + tool-call（并入 tool-result）+ image（用户附件缩略）；
 * file/media 忽略；宿主注入 user 消息（metadata.displayRole='system'，如 <hook_context> 技能索引）不投影。
 */

import type { AgentMessage } from '@cline/agents'
import { coerceImageMime } from './images'
import type { ChatImagePart, ChatImageMime, ChatMessage, ChatMessagePart, ChatToolCallPart } from '../../shared/ipc'

function stableArgs(args: unknown): string {
  try {
    return JSON.stringify(args) ?? ''
  } catch {
    return String(args)
  }
}

export class SnapshotFormatError extends Error {}

/**
 * SDK 宿主注入消息判定：role=user 且 metadata.displayRole='system'（beforeRun hook 的
 * `<hook_context>` 上下文、SDK run 提醒）。这类消息必须留在快照历史（模型上下文与下次 run
 * 的 restore 播种依赖它），但不得投影为舞台用户消息（否则按 role=user 右对齐渲染成「用户发的」），
 * 也不得参与标题派生（否则标题会取到 `<hook_context …>`）。仅 displayRole='system' 判入：
 * 真实排队用户消息（SDK consumePendingUserMessage）只带 userRunSpan 无 displayRole，须保持可见。
 */
export function isHostInjectedUserMessage(m: AgentMessage): boolean {
  if (m.role !== 'user') return false
  const meta: unknown = m.metadata
  return typeof meta === 'object' && meta !== null && (meta as { displayRole?: unknown }).displayRole === 'system'
}

/** 快照历史首条「真实用户」文本（跳过宿主注入消息，取首个非空 text part）；无则 null。标题派生用。 */
export function firstUserTextFromHistory(messages: readonly AgentMessage[]): string | null {
  for (const m of messages) {
    if (m.role !== 'user' || isHostInjectedUserMessage(m)) continue
    for (const p of m.content) {
      if (p.type === 'text' && p.text.trim() !== '') return p.text
    }
  }
  return null
}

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

/**
 * 快照 lastError 提取（「该会话上次 run 失败及原因」的持久 SSOT）。
 * SDK 实证语义（gateway.db 三快照对照）：失败 run → status='failed' + lastError 为非空 string
 * （如供应商配额错误 2056）；成功 run → lastError 键不存在；中止 run → status='aborted'。
 * 仅 failed + string 才返回，abort/成功/malformed 一律 null——中止是用户主动行为，不当错误展示。
 * selectThread 载荷消费：renderer 跨切会话/刷新恢复错误横幅（投影状态机在 run-started 清空实时面）。
 */
export function snapshotLastError(snapshot: unknown): string | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null
  const rec = snapshot as Record<string, unknown>
  if (rec['status'] !== 'failed') return null
  const err = rec['lastError']
  return typeof err === 'string' && err !== '' ? err : null
}

/** 快照消息 metadata.imageNames 提取（string[] 收窄；缺失/形态非法 → 空数组）。 */
function imageNamesOf(m: AgentMessage): string[] {
  const meta: unknown = m.metadata
  if (typeof meta !== 'object' || meta === null) return []
  const v = (meta as Record<string, unknown>)['imageNames']
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** 图片 part 的 mediaType 兜底（构造侧恒白名单 + dataUrl 前缀解析；两者皆失守按 png——理论不可达防御）。 */
function imageMimeOf(image: string, declared: string | undefined): ChatImageMime {
  const direct = coerceImageMime(declared)
  if (direct !== null) return direct
  const m = /^data:([^;,]+)/.exec(image)?.[1]
  const fromUrl = coerceImageMime(m)
  return fromUrl ?? 'image/png'
}

export function projectSnapshotMessages(messages: readonly AgentMessage[]): ChatMessage[] {
  // 第一遍全量收集 tool-result：快照形态里 result 在相邻 role=tool 消息（与本消息无关），
  // 收集范围限「本消息内」会漏掉全部结果 → 历史装载的工具卡恒 running 且无输出（实测教训）
  const results = new Map<string, { output: unknown; isError: boolean }>()
  for (const m of messages) {
    for (const p of m.content) {
      if (p.type === 'tool-result') results.set(p.toolCallId, { output: p.output, isError: p.isError === true })
    }
  }
  const out: ChatMessage[] = []
  for (const m of messages) {
    // role=tool（宿主注入类）不直接渲染；role=user 的宿主注入消息（hook_context 等）同样不渲染
    if (m.role !== 'user' && m.role !== 'assistant') continue
    if (isHostInjectedUserMessage(m)) continue
    // 附件名按本消息 image part 顺序对齐（send 构造时 metadata.imageNames 同序写入）
    const imageNames = imageNamesOf(m)
    let imageIdx = 0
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
      } else if (p.type === 'image') {
        // image 恒为 dataUrl string（send 构造归一化产物）；非 string/空串 = 异常快照形态，防御跳过
        if (typeof p.image !== 'string' || p.image === '') continue
        const part: ChatImagePart = {
          type: 'image',
          dataUrl: p.image,
          mediaType: imageMimeOf(p.image, p.mediaType)
        }
        const name = imageNames[imageIdx]
        if (name !== undefined) part.name = name
        imageIdx += 1
        parts.push(part)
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
      // file / media / tool-result：不投影（result 已并入 tool-call 展示；media 为模型生成媒体，另链路）
    }
    if (parts.length === 0) continue
    // 视觉连续合并：快照把一轮 think-act 拆为多条 assistant 消息（「无思考、纯工具」续条常见），
    // 相邻消息间「尾工具 ↔ 头工具」在 UI 上视觉连续——不合并会被消息边界切割工具分组
    // （分组语义 = 消息内连续 tool-call 段，见 MessageToolCallGroup）。user 消息天然断开。
    const last = out[out.length - 1]
    const firstType = parts[0]?.type
    const lastType = last !== undefined ? last.parts[last.parts.length - 1]?.type : undefined
    if (last !== undefined && last.role === 'assistant' && m.role === 'assistant' && firstType === 'tool-call' && lastType === 'tool-call') {
      last.parts.push(...parts)
      continue
    }
    out.push({ id: m.id, role: m.role, parts })
  }
  return out
}
