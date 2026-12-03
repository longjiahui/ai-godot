<script setup lang="ts">
/**
 * 舞台消息渲染器：thread 消息流（markdown 经 MarkdownPreviewer）。
 * 空态 = 收编舞台占位；滚动容器单点在本组件（AutoScrollView 贴底跟随）。
 * 需处于 App 级 AuiProvider 子树内。
 * run error 终态（state.lastError）= 舞台顶部红色横幅（供应商配额/网络等运行期失败可见，
 * 不再表现为「闪一下就结束」的静默；下次 run-started 由投影状态机自动清空）。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { LoaderCircle } from 'lucide-vue-next'
import { ThreadPrimitiveMessages, ThreadPrimitiveRoot, useAuiState } from '@assistant-ui/vue'
import MessageItem from '@/components/MessageItem.vue'
import AutoScrollView from '@/components/AutoScrollView.vue'
import { Alert } from '@/components/ui/alert'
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
    <!-- run error 终态横幅（供应商配额/网络等运行期失败；run-started 自动清空）。
         w-auto 覆写基座 w-full：flex 拉伸 = 容器宽 − margins（w-full + mx-3 会溢出 24px 压过分栏）；
         min-w-0 + overflow-wrap:anywhere 保证长 token（URL/错误码）可断不撑宽 -->
    <Alert
      v-if="state.lastError !== null"
      data-testid="stage-run-error"
      variant="destructive"
      class="mx-3 mb-1 flex-none w-auto min-w-0 rounded-md px-2 py-1 text-[11px] [overflow-wrap:anywhere]"
    >
      {{ state.lastError }}
    </Alert>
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
          <!-- 模型正在流式生成工具入参（tool-call-preparing 瞬态信号）：长参数可达数十秒，
               无此行则舞台视觉静默形似卡死；tool-started 后该行消失、工具卡接管 -->
          <div
            v-if="state.isRunning && state.toolPreparing"
            data-testid="tool-preparing"
            class="flex items-center gap-1.5 text-[11px] text-muted-foreground"
          >
            <LoaderCircle class="size-3 flex-none animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
            <span>正在准备工具参数…</span>
          </div>
        </div>
      </ThreadPrimitiveRoot>
    </AutoScrollView>
  </div>
</template>
