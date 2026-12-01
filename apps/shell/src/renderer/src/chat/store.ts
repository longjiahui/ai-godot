/**
 * chat 共享 store（renderer 模块单例）：ChatPanel（渲染/事件流）与 ThreadList
 * （会话切换）共用同一 ChatProjection 与当前会话游标。
 * 折叠状态机（applyChatEvent）与消息模型不变（projection.ts 纯函数）。
 */

import { reactive, ref } from 'vue'
import type { ChatMessage } from '../../../shared/ipc'
import { createChatProjection } from './projection'

export const chatStore = reactive(createChatProjection())

/** 当前会话 id（ThreadList 高亮游标；null = 尚未显式选择，首次 send 由 main 自动建）。 */
export const currentThreadId = ref<string | null>(null)

/** 会话切换：整体替换投影（快照派生消息；run 必不在进行——main 端 E_CHAT_RUNNING 拦截）。 */
export function replaceProjection(messages: ChatMessage[]): void {
  chatStore.messages = [...messages]
  chatStore.isRunning = false
  chatStore.currentAssistantId = null
  chatStore.lastError = null
}
