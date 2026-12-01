<script setup lang="ts">
/**
 * 单条消息：按角色区分（你 = 右对齐 accent 气泡；agent = 左对齐 markdown 正文）。
 * message 作用域由 ThreadPrimitiveMessages / MessagePrimitiveRoot 提供（s.message）；
 * 文本 part 渲染下沉到 MessageText（s.part 仅在 Parts slot 子组件中可用——实测教训）。
 */
import { computed } from 'vue'
import { MessagePrimitiveRoot, MessagePrimitiveParts, useAuiState } from '@assistant-ui/vue'
import MessageText from '@/components/MessageText.vue'

const message = useAuiState((s) => s.message)
const isUser = computed(() => message.value?.role === 'user')
</script>

<template>
  <MessagePrimitiveRoot
    class="flex flex-col gap-1"
    :class="isUser ? 'items-end' : 'items-start'"
  >
    <div v-if="isUser" class="max-w-[85%] rounded-sm bg-accent px-3 py-2 text-xs text-accent-foreground">
      <MessagePrimitiveParts>
        <template #text><MessageText /></template>
      </MessagePrimitiveParts>
    </div>
    <!-- Parts 渲染 fragment，class 须挂真实包裹元素（否则丢弃 + Vue 告警） -->
    <div v-else class="max-w-full text-xs text-foreground">
      <MessagePrimitiveParts>
        <template #text><MessageText /></template>
      </MessagePrimitiveParts>
    </div>
  </MessagePrimitiveRoot>
</template>
