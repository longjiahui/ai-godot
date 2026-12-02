<script setup lang="ts">
/**
 * 消息文本 part → MarkdownPreviewer + 流式光标（该 part running 时末尾闪烁条）。
 * 必须渲染在 MessagePrimitiveParts 的 #text slot 内（part 作用域由
 * PartByIndexProvider 提供，useAuiState s.part 仅在 slot 子组件中可用）。
 */
import { computed } from 'vue'
import { useAuiState } from '@assistant-ui/vue'
import MarkdownPreviewer from '@/components/MarkdownPreviewer.vue'

const currentPart = useAuiState((s) => s.part)
const source = computed(() => {
  const p = currentPart.value
  return p !== undefined && p.type === 'text' ? p.text : ''
})
/** 流式中 = 该 part 状态 running（与 MessageReasoning 同一判定面）。 */
const streaming = computed(() => {
  const p = currentPart.value as { status?: { type: string } } | undefined
  return p?.status?.type === 'running'
})
</script>

<template>
  <div>
    <MarkdownPreviewer :source="source" />
    <span
      v-if="streaming"
      class="mt-1 block h-3.5 w-2 animate-pulse bg-primary/70 motion-reduce:animate-none"
      aria-hidden="true"
    />
  </div>
</template>
