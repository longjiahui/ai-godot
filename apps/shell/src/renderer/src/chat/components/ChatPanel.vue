<script setup lang="ts">
/**
 * chat 面板（M3 / P0 冒烟）：
 * 自有 reactive store（ChatProjection）→ ExternalStoreAdapter → assistant-ui Vue
 * RuntimeAdapter → primitives 渲染（隔离层收敛在 ../runtime.ts 与本目录）。
 * 事件流订阅（main → renderer）驱动折叠状态机；每次事件后 sync() 推送 adapter 快照。
 */
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  AuiProvider,
  MessagePrimitiveParts,
  MessagePrimitiveRoot,
  ThreadPrimitiveMessages,
  ThreadPrimitiveRoot,
  ComposerPrimitiveInput,
  ComposerPrimitiveSend,
  ComposerPrimitiveCancel
} from '@assistant-ui/vue'
import type { ChatEvent } from '../../../../shared/ipc'
import { applyChatEvent, appendUserMessage, createChatProjection } from '../projection'
import { buildAuiConfig, createChatRuntime } from '../runtime'
import ToolCard from './ToolCard.vue'

const state = reactive(createChatProjection())
const chatError = ref<string | null>(null)

const { runtime, sync } = createChatRuntime(state, {
  onNew: async (text) => {
    appendUserMessage(state, text)
    sync()
    const res = await window.shell.chatSend(text)
    if (res.c !== 0) {
      // 业务错误（未配置 / run 单飞 / 空消息）：结构化展示，不匹配文案
      chatError.value = `${res.c}: ${res.message}`
    }
  },
  onCancel: async () => {
    await window.shell.chatAbort()
  }
})

const config = buildAuiConfig(runtime)

let unsubscribe: (() => void) | null = null

onMounted(() => {
  unsubscribe = window.shell.onChatEvent((ev: ChatEvent) => {
    try {
      applyChatEvent(state, ev)
    } catch (e) {
      // IPC 事件流协议违约：结构化暴露，不静默吞
      chatError.value = e instanceof Error ? e.message : String(e)
    }
    sync()
  })
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <AuiProvider :config="config">
    <div class="chat">
      <div class="chat__messages">
        <ThreadPrimitiveRoot class="chat__thread">
          <ThreadPrimitiveMessages class="chat__msglist">
            <MessagePrimitiveRoot class="chat__msg">
              <MessagePrimitiveParts>
                <template #tool-call><ToolCard /></template>
              </MessagePrimitiveParts>
            </MessagePrimitiveRoot>
          </ThreadPrimitiveMessages>
        </ThreadPrimitiveRoot>
      </div>
      <div v-if="chatError !== null || state.lastError !== null" class="chat__error">
        {{ chatError ?? state.lastError }}
      </div>
      <div class="chat__composer">
        <ComposerPrimitiveInput class="chat__input" placeholder="向 agent 下达指令…" />
        <ComposerPrimitiveSend class="chat__btn chat__btn--send">发送</ComposerPrimitiveSend>
        <ComposerPrimitiveCancel class="chat__btn chat__btn--cancel">停止</ComposerPrimitiveCancel>
      </div>
    </div>
  </AuiProvider>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.chat__messages {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.chat__thread,
.chat__msglist {
  height: 100%;
  overflow-y: auto;
}
.chat__msg {
  padding: 6px 10px;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.5;
}
.chat__error {
  border-top: 1px solid #b45252;
  background: rgba(180, 82, 82, 0.15);
  color: #e0a0a0;
  font-size: 12px;
  padding: 6px 10px;
}
.chat__composer {
  display: flex;
  gap: 6px;
  padding: 8px;
  border-top: 1px solid var(--anfo-border, #3c3c44);
}
.chat__input {
  flex: 1;
  background: transparent;
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 6px;
  color: inherit;
  padding: 6px 10px;
  font-size: 13px;
}
.chat__btn {
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  padding: 6px 12px;
  font-size: 13px;
  cursor: pointer;
}
.chat__btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.chat__btn--cancel {
  color: #d97a7a;
}
</style>
