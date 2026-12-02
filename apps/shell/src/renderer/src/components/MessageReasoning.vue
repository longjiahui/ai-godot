<script setup lang="ts">
/**
 * 思考（reasoning）part：流式期间灰字实时展开，run 结束自动折叠为「已思考」一行（可点击展开/收起）。
 * part 作用域由 MessagePrimitiveParts 的 #reasoning slot 提供（s.part）。
 * 折叠锚定 = part 流式态（status.running）消失即折叠；手动展开后不再自动收起（到下一段思考出现为止）。
 */
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Brain } from 'lucide-vue-next'
import { useAuiState } from '@assistant-ui/vue'
import AutoScrollView from '@/components/AutoScrollView.vue'

const part = useAuiState((s) => s.part)
const text = computed(() => (part.value !== undefined && part.value.type === 'reasoning' ? part.value.text : ''))
/** 流式中 = 该 part 状态 running（外部 store 状态面）。 */
const streaming = computed(() => {
  const p = part.value as { status?: { type: string } } | undefined
  return p?.status?.type === 'running'
})

const expanded = ref(true)
watch(streaming, (now, before) => {
  // 流式结束（thinking 段完成）→ 自动折叠；再次流式（下一段思考）→ 自动展开
  if (before === true && now === false) expanded.value = false
  if (now === true) expanded.value = true
})

function toggle(): void {
  expanded.value = !expanded.value
}
</script>

<template>
  <div v-if="text !== ''" class="w-full">
    <button
      class="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
      @click="toggle"
    >
      <Brain class="size-3" aria-hidden="true" />
      <span>{{ streaming ? '思考中…' : '已思考' }}</span>
      <ChevronDown v-if="expanded" class="size-3" aria-hidden="true" />
      <ChevronRight v-else class="size-3" aria-hidden="true" />
    </button>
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
