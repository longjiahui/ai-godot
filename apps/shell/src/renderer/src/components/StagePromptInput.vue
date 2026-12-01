<script setup lang="ts">
/**
 * 舞台底部 prompt 输入条（原型）：assistant-ui Vue 绑定 composer。
 * 运行时来自模块单例 useStageChat（与 StageMessages 共享同一线程）；
 * App 级 AuiProvider 提供作用域。发送 / 停止互斥（isRunning 单源 = 自有 store）。
 * 无独立底色与外层 padding：整体撑满舞台区域，与消息区同一块背景。
 */
import { ComposerPrimitiveInput, ComposerPrimitiveSend, ComposerPrimitiveCancel } from '@assistant-ui/vue'
import { SendHorizonal, Square } from 'lucide-vue-next'
import { useStageChat } from '@/composables/useStageChat'

const { state } = useStageChat()
</script>

<template>
  <ComposerPrimitiveInput
    class="max-h-32 w-full resize-none bg-transparent px-3 py-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none"
    placeholder="向 agent 下达指令…"
  />
  <div class="flex justify-end px-3 pb-2.5">
    <!-- 发送 / 停止互斥：运行中只显示停止，空闲只显示发送（isRunning 单源 = 自有 store） -->
    <ComposerPrimitiveSend
      v-if="!state.isRunning"
      class="inline-flex size-7 items-center justify-center rounded-sm bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
      title="发送"
    >
      <SendHorizonal class="size-3.5" />
    </ComposerPrimitiveSend>
    <ComposerPrimitiveCancel
      v-else
      class="inline-flex size-7 items-center justify-center rounded-sm border border-destructive/50 text-destructive transition-colors hover:bg-destructive/10"
      title="停止"
    >
      <Square class="size-3" />
    </ComposerPrimitiveCancel>
  </div>
</template>
