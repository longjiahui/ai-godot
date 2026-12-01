<script setup lang="ts">
/**
 * 工具调用卡：名称 + 入参（argsText 稳定 JSON）+ 结果（running 转圈 / 完成 / 失败）。
 * part 作用域由 MessagePrimitiveParts 的 #tool-call slot 提供（s.part，外部 store 状态面）。
 * 结果 JSON 截断展示（完整结果在 gateway 审计面可查——壳侧展示只求可读）。
 */
import { computed } from 'vue'
import { LoaderCircle, Wrench, TriangleAlert } from 'lucide-vue-next'
import { useAuiState } from '@assistant-ui/vue'

interface ToolCallPartView {
  toolName?: string
  argsText?: string
  result?: unknown
  isError?: boolean
  status?: { type: string }
}

const part = useAuiState((s) => s.part)
const view = computed<ToolCallPartView>(() => (part.value ?? {}) as ToolCallPartView)
const running = computed(() => view.value.status?.type === 'running')
const resultText = computed(() => {
  const r = view.value.result
  if (r === undefined) return null
  try {
    const json = JSON.stringify(r) ?? ''
    return json.length > 400 ? `${json.slice(0, 400)}…（截断）` : json
  } catch {
    return String(r)
  }
})
</script>

<template>
  <div data-testid="tool-card" class="w-full rounded-sm border border-border/70 bg-muted/30 px-2 py-1.5">
    <div class="flex items-center gap-1.5">
      <Wrench v-if="!running" class="size-3 flex-none text-muted-foreground" aria-hidden="true" />
      <LoaderCircle v-else class="size-3 flex-none animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
      <span class="truncate text-[11px] font-medium text-foreground">{{ view.toolName ?? 'tool' }}</span>
      <TriangleAlert v-if="view.isError === true" class="size-3 flex-none text-destructive" aria-hidden="true" />
      <span v-if="running" class="text-[10px] text-muted-foreground">执行中…</span>
    </div>
    <pre
      v-if="view.argsText !== undefined && view.argsText !== ''"
      class="mt-1 overflow-x-auto whitespace-pre-wrap font-mono text-[10px] leading-4 text-muted-foreground"
      >{{ view.argsText }}</pre
    >
    <pre
      v-if="resultText !== null"
      class="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-sm bg-background/60 px-1.5 py-1 font-mono text-[10px] leading-4"
      :class="view.isError === true ? 'text-destructive' : 'text-muted-foreground'"
      >{{ resultText }}</pre
    >
  </div>
</template>
