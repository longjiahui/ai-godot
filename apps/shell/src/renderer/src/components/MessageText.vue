<script setup lang="ts">
/**
 * 消息文本 part → MarkdownPreviewer。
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
</script>

<template>
  <MarkdownPreviewer :source="source" />
</template>
