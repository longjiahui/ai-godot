<script setup lang="ts">
/**
 * 工具调用分组（组级 collapse，折叠语义与 MessageReasoning 同构）：
 * - 分组单位 = 消息内「连续 tool-call 段」：每个视觉锚点（思考块/文本/图片等一切渲染可见块的
 *   part，即任何非 tool-call part）都切割分组，仅视觉上连续的 tool-call 归为一组，
 *   各组渲染在消息原位；
 * - 默认收起为摘要行（「工具调用 × N」+ chevron，恒渲染）；运行中自动展开（组内条目全部可见，
 *   执行中条目自带 spinner），完成自动收起；头行点击始终可手动切换（手动收起后运行期不再强开）；
 * - 组展开只到工具卡行这一级：单条卡的调用参数（MessageToolCall argsOpen）始终保持默认收起；
 * - 组内每条的入参沿用自身折叠逻辑（默认收起、点头行展开）。
 * 渲染位置：MessagePrimitiveParts 的 #tool-call slot 对每个 tool-call part 各渲染一次本组件，
 * 仅所在段组头（段内第一个 tool-call）实例渲染整组，其余实例渲染空。
 */
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, TriangleAlert } from 'lucide-vue-next'
import { useAuiState } from '@assistant-ui/vue'
import MessageToolCall, { type ToolCallPartView } from '@/components/MessageToolCall.vue'
import { Button } from '@/components/ui/button'

const message = useAuiState((s) => s.message)
const currentPart = useAuiState((s) => s.part)

/** 消息内 tool-call 连续段列表：非 tool-call part 即断段（思考块/文本/图片均分割分组）。 */
const segments = computed<ToolCallPartView[][]>(() => {
  const parts = message.value?.parts ?? []
  const segs: ToolCallPartView[][] = []
  let cur: ToolCallPartView[] = []
  for (const p of parts) {
    if (p !== null && typeof p === 'object' && (p as { type?: unknown }).type === 'tool-call') {
      // assistant-ui PartState（tool-call 分支）与视图形状结构兼容（字段超集），投影收窄
      cur.push(p as ToolCallPartView)
    } else if (cur.length > 0) {
      segs.push(cur)
      cur = []
    }
  }
  if (cur.length > 0) segs.push(cur)
  return segs
})

/** 当前实例所属连续段（slot 作用域 part 的 toolCallId 定位）。 */
const tools = computed<ToolCallPartView[]>(() => {
  const cur = currentPart.value as { toolCallId?: string } | undefined
  if (cur?.toolCallId === undefined) return []
  return segments.value.find((seg) => seg.some((t) => t.toolCallId === cur.toolCallId)) ?? []
})

/** 仅组头实例渲染整组（所属段的第一个 tool-call part）。 */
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
/** 组整体状态：任一失败 → 红警示，否则安静（成功无 indicator）。 */
const hasError = computed(() => tools.value.some((t) => t.isError === true))
const expanded = ref(false)

// 运行中自动展开、完成自动收起（与 MessageReasoning 同构）。immediate 必需：
// 组随首个 tool-call part 挂载时 running 已为 true，错过 false→true 边沿；
// 历史装载挂载时 running=false，保持收起。手动切换后 watch 仅在边沿干预，尊重用户操作。
watch(
  running,
  (now) => {
    expanded.value = now
  },
  { immediate: true },
)

/** 展示集合：展开态（运行中自动展开 / 手动展开）列出组内全部条目；收起态仅摘要行。 */
const shown = computed<ToolCallPartView[]>(() => (expanded.value ? tools.value : []))
</script>

<template>
  <div v-if="isHead && tools.length > 0" class="flex w-full flex-col gap-1.5">
    <Button
      variant="ghost"
      class="h-auto self-start gap-1.5 rounded-md px-0 py-0.5 text-[11px] text-muted-foreground select-none hover:bg-transparent hover:text-foreground [&_svg]:size-3"
      @click="expanded = !expanded"
    >
      <!-- 成功组无 indicator（安静即成功）；组内有失败才显示红警示 -->
      <TriangleAlert v-if="hasError" class="flex-none text-destructive" aria-hidden="true" />
      <span>工具调用 × {{ tools.length }}</span>
      <ChevronDown v-if="expanded" aria-hidden="true" />
      <ChevronRight v-else aria-hidden="true" />
    </Button>
    <MessageToolCall v-for="t in shown" :key="t.toolCallId" :part="t" />
  </div>
</template>
