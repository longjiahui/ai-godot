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
 * 组装 external-store 运行时。state 每次变更后调用 sync() 推送新 adapter 快照
 * （messages 引用随 reactive 数组原地变化，需以新 adapter 对象通知 runtime）。
 */
export function createChatRuntime(
  state: ChatProjection,
  callbacks: ChatRuntimeCallbacks
): { runtime: ExternalStoreRuntimeCore; sync: () => void } {
  const buildAdapter = () => ({
    messages: state.messages as readonly ChatMessage[],
    convertMessage: convertChatMessage,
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
