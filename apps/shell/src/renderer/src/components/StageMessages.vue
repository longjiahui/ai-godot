<script setup lang="ts">
/**
 * 舞台消息渲染器：thread 消息流（markdown 经 MarkdownPreviewer）。
 * 空态 = 收编舞台占位；滚动容器单点在本组件。需处于 App 级 AuiProvider 子树内。
 */
import { computed } from 'vue'
import { ThreadPrimitiveMessages, ThreadPrimitiveRoot, useAuiState } from '@assistant-ui/vue'
import MessageItem from '@/components/MessageItem.vue'

const empty = useAuiState((s) => s.thread.messages.length === 0)
const emptyRef = computed(() => empty.value)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div v-if="emptyRef" class="flex flex-1 items-center justify-center p-6">
      <p class="text-center text-xs text-muted-foreground">
        与 agent 开始对话 — 消息与执行过程将在这里展示
      </p>
    </div>
    <ThreadPrimitiveRoot v-else class="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
      <!-- 实测：ThreadPrimitiveMessages（及其内部 provider 链）渲染 fragment，class 被丢弃——
           flex/gap 必须挂真实包裹元素，消息行（MessagePrimitiveRoot 的 div）才是其子元素 -->
      <div class="flex flex-col gap-6">
        <ThreadPrimitiveMessages>
          <MessageItem />
        </ThreadPrimitiveMessages>
      </div>
    </ThreadPrimitiveRoot>
  </div>
</template>
