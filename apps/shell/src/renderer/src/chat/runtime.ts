/**
 * assistant-ui Vue 绑定的运行时组装（隔离层）：
 * 自有 store（ChatProjection）→ ExternalStoreAdapter → ExternalStoreRuntimeCore →
 * AssistantRuntimeImpl → RuntimeAdapter → AuiConfig。
 * @assistant-ui/vue 的全部调用收敛在本目录，可整体替换回自研 Vue chat 组件（vue.md §4）。
 */

import {
  AssistantRuntimeImpl,
  ExternalStoreRuntimeCore
} from '@assistant-ui/core/internal'
import { RuntimeAdapter } from '@assistant-ui/core/react'
import type { AppendMessage, ThreadMessageLike } from '@assistant-ui/core'
import { AuiConfig } from '@assistant-ui/vue'
import type { ChatMessage, ChatProjection, ChatToolCallPart } from '../../../shared/ipc'

/** 自有消息模型 → assistant-ui ThreadMessageLike（纯投影）。 */
export function convertChatMessage(m: ChatMessage): ThreadMessageLike {
  return {
    id: m.id,
    role: m.role,
    content: m.parts.map((p) => {
      if (p.type === 'text') return { type: 'text' as const, text: p.text }
      if (p.type === 'reasoning') return { type: 'reasoning' as const, text: p.text }
      // 图片附件：dataUrl 直通 aui ImageMessagePart.image（渲染源；objectURL 预览同受 <img> 支持）
      if (p.type === 'image') {
        return {
          type: 'image' as const,
          image: p.dataUrl,
          ...(p.name !== undefined ? { filename: p.name } : {})
        }
      }
      const tool = p as ChatToolCallPart
      return {
        type: 'tool-call' as const,
        toolCallId: tool.toolCallId,
        toolName: tool.toolName,
        // args 为可选；argsText（本模块 stableArgs 产物，恒为合法 JSON）直接承载入参显示
        argsText: tool.argsText,
        result: tool.output,
        isError: tool.isError || undefined
      }
    })
  }
}

export interface ChatRuntimeCallbacks {
  /** 用户发送：提取文本 → append user 消息 → IPC chat:send（由组件实现） */
  onNew: (text: string) => Promise<void>
  /** 取消：IPC chat:abort（由组件实现） */
  onCancel: () => Promise<void>
}

/**
 * 组装 external-store 运行时。state 每次变更后调用 sync() 推送新 adapter 快照。
 *
 * 必须每次给 core 一份「新身份」的 messages 数组与 convertMessage 函数：
 * ExternalStoreThreadRuntimeCore._updateStoreSnapshot 在 oldStore.messages === store.messages
 * 且 isRunning 未变时 early-return（不重算消息），且 ThreadMessageConverter 按源对象引用缓存
 * 转换结果——而 ChatProjection 是 Vue 风格的原地 mutate（text-delta 追加到同一消息对象），
 * 同引用提交会让流式 delta 全部被吞、内容只在 isRunning 翻转（run 起止）时一次性出现。
 * 浅拷贝数组 + 每次新包装函数 = 每次同步强制重算转换（chat 规模下开销可忽略）。
 */
export function createChatRuntime(
  state: ChatProjection,
  callbacks: ChatRuntimeCallbacks
): { runtime: ExternalStoreRuntimeCore; sync: () => void } {
  const buildAdapter = () => ({
    messages: [...state.messages] as readonly ChatMessage[],
    convertMessage: (m: ChatMessage): ThreadMessageLike => convertChatMessage(m),
    isRunning: state.isRunning,
    onNew: async (message: AppendMessage): Promise<void> => {
      const text = message.content
        .map((c) => (c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
        .join('')
      await callbacks.onNew(text)
    },
    onCancel: callbacks.onCancel
  })
  const runtime = new ExternalStoreRuntimeCore(buildAdapter())
  const sync = (): void => {
    runtime.setAdapter(buildAdapter())
  }
  return { runtime, sync }
}

/** RuntimeAdapter + AuiConfig 组装（AuiProvider 的 config prop）。 */
export function buildAuiConfig(runtime: ExternalStoreRuntimeCore) {
  // AssistantRuntimeImpl 接受 AssistantRuntimeCore 实现（ExternalStoreRuntimeCore 为其 external-store 实现）
  const assistantRuntime = new AssistantRuntimeImpl(runtime)
  return AuiConfig({ threads: RuntimeAdapter(assistantRuntime) })
}
