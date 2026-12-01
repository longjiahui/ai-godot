<script setup lang="ts">
/**
 * 舞台底部 prompt 输入条：assistant-ui Vue 绑定 composer。
 * 运行时来自模块单例 useStageChat（与 StageMessages 共享同一线程）；
 * App 级 AuiProvider 提供作用域。发送 / 停止互斥（isRunning 单源 = 自有 store）。
 * 无独立底色与外层 padding：整体撑满舞台区域，与消息区同一块背景。
 * 发送期业务错误（未进 run）内联结构化展示（code 分流语义，message 仅展示）。
 */
import { computed } from 'vue'
import { ComposerPrimitiveInput, ComposerPrimitiveSend, ComposerPrimitiveCancel } from '@assistant-ui/vue'
import { SendHorizonal, Square } from 'lucide-vue-next'
import { useProjects } from '@/composables/useProjects'
import { useStageChat } from '@/composables/useStageChat'

const { selectedProject, selectedSession, switchBlocked } = useProjects()
const { state, sendError } = useStageChat()

/** 无项目/无会话/运行锁定 → composer 只读（结构化提示占位说明原因）。 */
const blocked = computed(() => selectedProject.value === null || selectedSession.value === null)
const placeholder = computed(() => {
  if (selectedProject.value === null) return '先在左侧选择一个项目…'
  if (selectedSession.value === null) return '先新建或选择一个会话…'
  if (switchBlocked.value) return '会话运行中，等待完成或停止…'
  return '向 agent 下达指令…'
})
</script>

<template>
  <div class="flex flex-none flex-col">
    <p
      v-if="sendError !== null"
      data-testid="stage-send-error"
      class="mx-3 mb-1 rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
      :title="sendError.code"
    >
      {{ sendError.code }}：{{ sendError.message }}
    </p>
    <ComposerPrimitiveInput
      data-testid="composer-input"
      class="max-h-32 w-full resize-none bg-transparent px-3 py-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      :placeholder="placeholder"
      :disabled="blocked || switchBlocked"
    />
    <div class="flex justify-end px-3 pb-2.5">
      <!-- 发送 / 停止互斥：运行中只显示停止，空闲只显示发送（isRunning 单源 = 自有 store） -->
      <ComposerPrimitiveSend
        v-if="!state.isRunning"
        data-testid="composer-send"
        class="inline-flex size-7 items-center justify-center rounded-sm bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
        title="发送"
      >
        <SendHorizonal class="size-3.5" />
      </ComposerPrimitiveSend>
      <ComposerPrimitiveCancel
        v-else
        data-testid="composer-cancel"
        class="inline-flex size-7 items-center justify-center rounded-sm border border-destructive/50 text-destructive transition-colors hover:bg-destructive/10"
        title="停止"
      >
        <Square class="size-3" />
      </ComposerPrimitiveCancel>
    </div>
  </div>
</template>
