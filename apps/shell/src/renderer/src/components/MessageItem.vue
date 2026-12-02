<script setup lang="ts">
/**
 * 单条消息：按角色区分（你 = 右对齐 accent 气泡；agent = 左对齐正文）。
 * message 作用域由 ThreadPrimitiveMessages / MessagePrimitiveRoot 提供（s.message）；
 * part 作用域仅在 Parts slot 子组件中可用——文本/思考/工具卡各自下沉（实测教训）。
 * 工具调用卡：agent 面工具（editor_start/test_run 等）的执行过程展示（running/result/isError）。
 */
import { computed } from 'vue'
import { MessagePrimitiveRoot, MessagePrimitiveParts, useAuiState } from '@assistant-ui/vue'
import MessageText from '@/components/MessageText.vue'
import MessageReasoning from '@/components/MessageReasoning.vue'
import MessageToolCallGroup from '@/components/MessageToolCallGroup.vue'

const message = useAuiState((s) => s.message)
const isUser = computed(() => message.value?.role === 'user')
</script>

<template>
  <MessagePrimitiveRoot
    class="flex flex-col gap-1"
    :class="isUser ? 'items-end' : 'items-start'"
  >
    <!-- 用户：右对齐 primary 色调气泡（方角，Lyra 基调） -->
    <div
      v-if="isUser"
      class="max-w-[85%] rounded-sm bg-primary/10 px-3 py-2 text-xs leading-5 text-foreground ring-1 ring-inset ring-primary/25"
    >
      <MessagePrimitiveParts>
        <template #text><MessageText /></template>
      </MessagePrimitiveParts>
    </div>
    <!-- agent：左对齐正文（Parts 渲染 fragment，class 须挂真实包裹元素） -->
    <div v-else class="flex max-w-full flex-col gap-2.5 text-[13px] text-foreground">
      <MessagePrimitiveParts>
        <template #text><MessageText /></template>
        <template #reasoning><MessageReasoning /></template>
        <template #tool-call><MessageToolCallGroup /></template>
      </MessagePrimitiveParts>
    </div>
  </MessagePrimitiveRoot>
</template>
