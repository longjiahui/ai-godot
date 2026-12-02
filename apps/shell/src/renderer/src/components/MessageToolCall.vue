<script lang="ts">
/** 工具调用 part 渲染视图（external store 状态树 part 的投影形状）。 */
export interface ToolCallPartView {
  toolCallId?: string
  toolName?: string
  argsText?: string
  result?: unknown
  isError?: boolean
  status?: { type: string }
}
</script>

<script setup lang="ts">
/**
 * 单条工具调用（无框融入消息流）：状态化头行（执行中 spinner / 成功绿勾 / 失败红警示）+ tool 名。
 * 入参默认折叠（点头行展开/收起）；无参数（空串或 {}）不渲染入参区、头行不可点。
 * 结果 JSON 截断展示（完整结果在 gateway 审计面可查——壳侧展示只求可读）。
 * 数据经 props 传入（组渲染逐条传 part）；part 作用域版见 MessageToolCallGroup（s.message 面取数）。
 */
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, CircleCheck, LoaderCircle, TriangleAlert } from 'lucide-vue-next'
import AutoScrollView from '@/components/AutoScrollView.vue'

const props = defineProps<{ part: ToolCallPartView }>()

const view = computed(() => props.part)
const running = computed(() => view.value.status?.type === 'running')
const argsText = computed(() => view.value.argsText ?? '')
/** 无参数 = 空串或空对象字面量（argsText = JSON.stringify(input)，事件流/快照两路径一致）。 */
const hasArgs = computed(() => {
  const t = argsText.value.trim()
  return t !== '' && t !== '{}'
})
const argsOpen = ref(false)

function toggleArgs(): void {
  if (hasArgs.value) argsOpen.value = !argsOpen.value
}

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
  <div data-testid="tool-card" class="w-full">
    <!-- 可点头行：无参数（空串或 {}）不可点也无按钮语义；aria 属性随之收敛 -->
    <div
      class="flex items-center gap-1.5 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
      :class="hasArgs ? 'cursor-pointer select-none' : ''"
      :role="hasArgs ? 'button' : undefined"
      :tabindex="hasArgs ? 0 : undefined"
      :aria-expanded="hasArgs ? argsOpen : undefined"
      @click="toggleArgs"
      @keydown.enter.prevent="toggleArgs"
    >
      <LoaderCircle
        v-if="running"
        class="size-3 flex-none animate-spin text-primary motion-reduce:animate-none"
        aria-hidden="true"
      />
      <CircleCheck v-else-if="view.isError !== true" class="size-3 flex-none text-chart-2" aria-hidden="true" />
      <TriangleAlert v-else class="size-3 flex-none text-destructive" aria-hidden="true" />
      <span class="truncate text-[11px] font-medium text-foreground">{{ view.toolName ?? 'tool' }}</span>
      <span v-if="running" class="flex-none text-[10px] text-muted-foreground">执行中…</span>
      <span v-else-if="view.isError === true" class="flex-none text-[10px] text-destructive">失败</span>
      <ChevronDown v-if="hasArgs && argsOpen" class="ml-auto size-3 flex-none text-muted-foreground" aria-hidden="true" />
      <ChevronRight v-else-if="hasArgs" class="ml-auto size-3 flex-none text-muted-foreground" aria-hidden="true" />
    </div>
    <!-- 入参：pre-wrap + break-all 任意字符处折行，永不横向溢出（无 overflow-x 类） -->
    <div
      v-if="hasArgs && argsOpen"
      class="mt-1 whitespace-pre-wrap break-all pl-[18px] font-mono text-[10.5px] leading-4 text-muted-foreground"
      >{{ argsText }}</div
    >
    <!-- 结果：max-h-32 贴底跟随（initialToBottom=false：一次性插入停在开头不跳尾部） -->
    <AutoScrollView
      v-if="resultText !== null"
      class="mt-1 max-h-32"
      :initial-to-bottom="false"
    >
      <div
        class="whitespace-pre-wrap break-all pl-[18px] font-mono text-[10.5px] leading-4"
        :class="view.isError === true ? 'text-destructive' : 'text-muted-foreground'"
        >{{ resultText }}</div
      >
    </AutoScrollView>
  </div>
</template>
