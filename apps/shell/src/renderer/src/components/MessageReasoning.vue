<script setup lang="ts">
/**
 * 思考（reasoning）part：默认折叠；流式开始时自动展开（灰字实时可见），结束后自动折叠；
 * 头行点击始终可手动切换。
 * part 作用域由 MessagePrimitiveParts 的 #reasoning slot 提供（s.part）。
 */
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Brain } from 'lucide-vue-next'
import { useAuiState } from '@assistant-ui/vue'
import AutoScrollView from '@/components/AutoScrollView.vue'
import { Button } from '@/components/ui/button'

const part = useAuiState((s) => s.part)
const text = computed(() => (part.value !== undefined && part.value.type === 'reasoning' ? part.value.text : ''))
/** 流式中 = 该 part 状态 running（外部 store 状态面）。 */
const streaming = computed(() => {
  const p = part.value as { status?: { type: string } } | undefined
  return p?.status?.type === 'running'
})

const expanded = ref(false)

/** 折叠态预览：思考内容的第一行（trim 后由 truncate 兜底截断）。 */
const firstLine = computed(() => (text.value.split('\n')[0] ?? '').trim())

// 流式开始 → 展开；结束 → 折叠。immediate 必需：首 delta 到达时组件才挂载，
// 此时 streaming 已为 true，错过 false→true 边沿；历史消息挂载时 streaming=false，不受影响。
watch(
  streaming,
  (now) => {
    expanded.value = now
  },
  { immediate: true },
)

function toggle(): void {
  expanded.value = !expanded.value
}
</script>

<template>
  <div v-if="text !== ''" class="w-full">
    <Button
      variant="ghost"
      class="h-auto max-w-full gap-1 rounded-md px-0 py-0.5 text-[11px] text-muted-foreground hover:bg-transparent hover:text-foreground [&_svg]:size-3"
      @click="toggle"
    >
      <Brain aria-hidden="true" class="shrink-0" />
      <span class="shrink-0">{{ streaming ? '思考中…' : '思考' }}</span>
      <ChevronDown v-if="expanded" aria-hidden="true" />
      <ChevronRight v-else aria-hidden="true" />
      <!-- 折叠态预览：思考内容第一行，单行截断（min-w-0 保证 flex 内可收缩） -->
      <span
        v-if="!expanded && firstLine !== ''"
        class="min-w-0 truncate text-left text-muted-foreground/70"
        >{{ firstLine }}</span
      >
    </Button>
    <!-- 展开态：左边框引用式降权（无底色），不与正文争视觉权重。
         贴底跟随（思考流式增长时跟随到底，用户上翻不打断）；
         initialToBottom=false：完成后手动展开停在开头，不跳到尾部 -->
    <AutoScrollView v-if="expanded" class="mt-1 max-h-48" :initial-to-bottom="false">
      <div
        class="whitespace-pre-wrap border-l-2 border-primary/25 pl-2.5 text-[12px] leading-5 text-muted-foreground"
        >{{ text }}</div
      >
    </AutoScrollView>
  </div>
</template>
