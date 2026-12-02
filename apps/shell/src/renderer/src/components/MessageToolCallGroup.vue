<script setup lang="ts">
/**
 * 工具调用分组（组级 collapse）：
 * - 运行中：只显示最新一条（前序条目隐藏，跑完自动收组）；
 * - 完成：默认收起为摘要行（状态图标 + 「工具调用 × N」），点击展开全部 / 再点收起；
 * - 组内每条的入参沿用自身折叠逻辑（默认收起、点头行展开）。
 * 渲染位置：MessagePrimitiveParts 的 #tool-call slot 对每个 tool-call part 各渲染一次本组件，
 * 仅组头（第一个 tool-call）实例渲染整组，其余实例渲染空——保持工具组在消息原位。
 */
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, CircleCheck, TriangleAlert } from 'lucide-vue-next'
import { useAuiState } from '@assistant-ui/vue'
import MessageToolCall, { type ToolCallPartView } from '@/components/MessageToolCall.vue'
import { Button } from '@/components/ui/button'

const message = useAuiState((s) => s.message)
const currentPart = useAuiState((s) => s.part)

const tools = computed<ToolCallPartView[]>(() => {
  const parts = message.value?.parts ?? []
  const out: ToolCallPartView[] = []
  for (const p of parts) {
    if (p !== null && typeof p === 'object' && (p as { type?: unknown }).type === 'tool-call') {
      // assistant-ui PartState（tool-call 分支）与视图形状结构兼容（字段超集），投影收窄
      out.push(p as ToolCallPartView)
    }
  }
  return out
})

/** 仅组头实例渲染整组（toolCallId 对齐第一个 tool-call part）。 */
const isHead = computed(() => {
  const cur = currentPart.value as { toolCallId?: string } | undefined
  const first = tools.value[0]
  return (
    cur !== undefined &&
    cur.toolCallId !== undefined &&
    first !== undefined &&
    first.toolCallId !== undefined &&
    cur.toolCallId === first.toolCallId
  )
})

/** 运行中 = 任一成员 part 处于 running（外部 store 状态面）。 */
const running = computed(() => tools.value.some((t) => t.status?.type === 'running'))
/** 组整体状态：任一失败 → 红警示，否则绿勾。 */
const hasError = computed(() => tools.value.some((t) => t.isError === true))
const latest = computed(() => tools.value[tools.value.length - 1])
const expanded = ref(false)

/** 展示集合：运行中恒最新一条；静止时仅展开态列出全部。 */
const shown = computed<ToolCallPartView[]>(() => {
  if (running.value) return latest.value !== undefined ? [latest.value] : []
  return expanded.value ? tools.value : []
})
</script>

<template>
  <div v-if="isHead && tools.length > 0" class="flex w-full flex-col gap-1.5">
    <template v-if="!running">
      <Button
        variant="ghost"
        class="h-auto self-start gap-1.5 rounded-md px-0 py-0.5 text-[11px] text-muted-foreground select-none hover:bg-transparent hover:text-foreground [&_svg]:size-3"
        @click="expanded = !expanded"
      >
        <CircleCheck v-if="!hasError" class="flex-none text-chart-2" aria-hidden="true" />
        <TriangleAlert v-else class="flex-none text-destructive" aria-hidden="true" />
        <span>工具调用 × {{ tools.length }}</span>
        <ChevronDown v-if="expanded" aria-hidden="true" />
        <ChevronRight v-else aria-hidden="true" />
      </Button>
    </template>
    <MessageToolCall v-for="t in shown" :key="t.toolCallId" :part="t" />
  </div>
</template>
