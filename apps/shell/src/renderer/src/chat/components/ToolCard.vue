<script setup lang="ts">
/**
 * 工具调用卡（P0-vue-4：mock tool-call part → tool-fallback 等价渲染）。
 * part 数据来自 MessagePrimitiveParts 的 PartByIndexProvider 作用域（useAuiState s.part）。
 */
import { computed } from 'vue'
import { useAuiState } from '@assistant-ui/vue'

const part = useAuiState((s) => s.part)

const tool = computed(() => {
  const p = part.value
  if (p === undefined || p.type !== 'tool-call') return null
  return p
})

const statusLabel = computed(() => {
  const t = tool.value
  if (t === null) return ''
  const status = t.status
  if (status.type === 'running') return '执行中…'
  if (status.type === 'requires-action') return '等待输入…'
  if (status.type === 'incomplete') return t.isError === true ? '失败' : '未完成'
  return '完成'
})

const argsText = computed(() => {
  const t = tool.value
  if (t === null) return ''
  if (typeof t.argsText === 'string' && t.argsText.length > 0) return t.argsText
  return JSON.stringify(t.args ?? {})
})

const resultText = computed(() => {
  const t = tool.value
  if (t === null) return ''
  if (t.result === undefined || t.result === null) return ''
  try {
    return JSON.stringify(t.result, null, 2)
  } catch {
    return String(t.result)
  }
})
</script>

<template>
  <div
    v-if="tool !== null"
    class="toolcard"
    :class="{ 'toolcard--error': tool.isError === true }"
  >
    <div class="toolcard__head">
      <span class="toolcard__name">⚙ {{ tool.toolName }}</span>
      <span class="toolcard__status">{{ statusLabel }}</span>
    </div>
    <details class="toolcard__section">
      <summary>参数</summary>
      <pre>{{ argsText }}</pre>
    </details>
    <details v-if="resultText !== ''" class="toolcard__section" :open="tool.isError === true">
      <summary>结果</summary>
      <pre>{{ resultText }}</pre>
    </details>
  </div>
</template>

<style scoped>
.toolcard {
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 6px;
  padding: 6px 10px;
  margin: 4px 0;
  font-size: 12px;
  background: rgba(255, 255, 255, 0.03);
}
.toolcard--error {
  border-color: #b45252;
}
.toolcard__head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: baseline;
}
.toolcard__name {
  font-weight: 600;
}
.toolcard__status {
  color: var(--anfo-dim, #8a8a94);
}
.toolcard--error .toolcard__status {
  color: #d97a7a;
}
.toolcard__section {
  margin-top: 4px;
}
.toolcard__section pre {
  margin: 4px 0 0;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--anfo-dim, #a9a9b2);
  max-height: 160px;
  overflow: auto;
}
</style>
