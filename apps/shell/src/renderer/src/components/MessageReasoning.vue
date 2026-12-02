<script setup lang="ts">
/**
 * 思考（reasoning）part：默认展开（流式灰字实时可见），头行点击手动折叠/展开，无自动折叠。
 * part 作用域由 MessagePrimitiveParts 的 #reasoning slot 提供（s.part）。
 */
import { computed, ref } from 'vue'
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

const expanded = ref(true)

function toggle(): void {
  expanded.value = !expanded.value
}
</script>

<template>
  <div v-if="text !== ''" class="w-full">
    <Button
      variant="ghost"
      class="h-auto gap-1 rounded-md px-0 py-0.5 text-[11px] text-muted-foreground hover:bg-transparent hover:text-foreground [&_svg]:size-3"
      @click="toggle"
    >
      <Brain aria-hidden="true" />
      <span>{{ streaming ? '思考中…' : '已思考' }}</span>
      <ChevronDown v-if="expanded" aria-hidden="true" />
      <ChevronRight v-else aria-hidden="true" />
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
