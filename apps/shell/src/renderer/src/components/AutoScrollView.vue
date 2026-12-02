<script setup lang="ts">
// 贴底自动跟随 + 顶部触达事件的行为封装：滚动容器本体复用 anfo Scroll
// （细滚动条视觉），本组件只负责滚动行为，经 Scroll 暴露的 viewport 操作。
// initialToBottom=false 时跳过挂载初始滚底（完成后手动展开/一次性插入的
// 内容应停在开头；流式跟随不受影响——nearBottom 初始仍为 true）
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Scroll, type ScrollExposed } from '@/components/anfo'

const props = withDefaults(
  defineProps<{
    /** 距底部多少像素内视为「贴底」；贴底时内容变化自动跟随滚动 */
    threshold?: number
    /** 距顶部多少像素内视为「滚到顶」，触发 reachTop（向上加载更早内容用） */
    topThreshold?: number
    /** 挂载时是否初始定位到底部（默认 true；流式容器恒 true） */
    initialToBottom?: boolean
  }>(),
  { threshold: 80, topThreshold: 40, initialToBottom: true },
)

const emit = defineEmits<{ reachTop: [] }>()

const scrollRef = ref<ScrollExposed | null>(null)
const containerRef = computed(() => scrollRef.value?.viewport ?? null)
let nearBottom = true
let observer: MutationObserver | null = null
// preserveScrollPosition 视口补偿会产生一次程序化滚动事件：该事件不算「到达顶部」，
// 置位标记由 onScroll 消费一次（位置无变化时不产生事件，标记不会误吞真实滚动）
let adjustingScroll = false

function scrollToBottom() {
  const el = containerRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

function updateNearBottom() {
  const el = containerRef.value
  if (!el) return
  nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= props.threshold
}

function onScroll() {
  // 仅更新贴底状态，不在此强制滚动：否则用户手动滚动到阈值内会被立即拉回底部，
  // 表现为「滚不动」。内容变化时的跟随由 MutationObserver 负责。
  updateNearBottom()
  if (adjustingScroll) {
    adjustingScroll = false
    return
  }
  if (containerRef.value && containerRef.value.scrollTop <= props.topThreshold) {
    emit('reachTop')
  }
}

function setupObserver() {
  const el = containerRef.value
  if (!el || observer) return
  observer = new MutationObserver(() => {
    // 内容变化（流式文本、markdown 渲染增高、列表新增）时贴底跟随；
    // 用户上翻阅读历史（nearBottom=false）时不打断。
    if (nearBottom) scrollToBottom()
  })
  observer.observe(el, {
    childList: true,
    subtree: true,
    characterData: true,
  })
}

onMounted(() => {
  setupObserver()
  // 初始定位到底部（父组件内容挂载后；如切换数据源还需父组件主动调用）
  void nextTick(() => {
    if (props.initialToBottom) scrollToBottom()
  })
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

/**
 * 在内容顶部追加（prepend）时保持视口位置：记录容器高度与滚动位置 → 执行同步
 * mutate → 渲染完成后按高度增量补偿 scrollTop，用户视觉上停留在原内容处不跳动。
 */
async function preserveScrollPosition(mutate: () => void) {
  const el = containerRef.value
  if (!el) return
  const prevHeight = el.scrollHeight
  const prevTop = el.scrollTop
  mutate()
  await nextTick()
  const next = prevTop + (el.scrollHeight - prevHeight)
  if (next !== el.scrollTop) {
    adjustingScroll = true
    el.scrollTop = next
  }
}

defineExpose({ scrollToBottom, preserveScrollPosition })
</script>

<template>
  <Scroll ref="scrollRef" @scroll="onScroll">
    <slot />
  </Scroll>
</template>
