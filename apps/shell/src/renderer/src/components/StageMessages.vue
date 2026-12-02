<script setup lang="ts">
/**
 * 舞台消息渲染器：thread 消息流（markdown 经 MarkdownPreviewer）。
 * 空态 = 收编舞台占位；滚动容器单点在本组件（AutoScrollView 贴底跟随）。
 * 需处于 App 级 AuiProvider 子树内。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { ThreadPrimitiveMessages, ThreadPrimitiveRoot, useAuiState } from '@assistant-ui/vue'
import MessageItem from '@/components/MessageItem.vue'
import AutoScrollView from '@/components/AutoScrollView.vue'
import { useStageChat } from '@/composables/useStageChat'

const empty = useAuiState((s) => s.thread.messages.length === 0)
const emptyRef = computed(() => empty.value)

// 消息滚动容器（贴底跟随）：挂载初始滚底 + 内容增长跟随（流式回复增高）
const scroller = ref<InstanceType<typeof AutoScrollView> | null>(null)

// run 启动（发送）→ 滚底：用户上翻阅读时发送新消息也应定位到最新内容
// （MutationObserver 跟随只覆盖「本就贴底」的场景，此处补 run 启动时机）
const { state } = useStageChat()
watch(
  () => state.isRunning,
  (running) => {
    if (running) void nextTick(() => scroller.value?.scrollToBottom())
  },
)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div v-if="emptyRef" class="flex flex-1 items-center justify-center p-6">
      <p class="text-center text-xs text-muted-foreground">
        与 agent 开始对话 — 消息与执行过程将在这里展示
      </p>
    </div>
    <AutoScrollView v-else ref="scroller" class="min-h-0 flex-1">
      <ThreadPrimitiveRoot>
        <!-- 实测：ThreadPrimitiveMessages（及其内部 provider 链）渲染 fragment，class 被丢弃——
             flex/gap 必须挂真实包裹元素，消息行（MessagePrimitiveRoot 的 div）才是其子元素；
             内边距同挂内层包裹（Scroll 约定：布局/内边距不挂滚动容器根节点） -->
        <div class="flex flex-col gap-6 px-6 pb-4">
          <ThreadPrimitiveMessages>
            <MessageItem />
          </ThreadPrimitiveMessages>
        </div>
      </ThreadPrimitiveRoot>
    </AutoScrollView>
  </div>
</template>
