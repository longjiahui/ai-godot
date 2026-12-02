<script setup lang="ts">
/**
 * 舞台底部 prompt 输入条：assistant-ui Vue 绑定 composer。
 * 运行时来自模块单例 useStageChat（与 StageMessages 共享同一线程）；
 * App 级 AuiProvider 提供作用域。发送 / 停止互斥（isRunning 单源 = 自有 store）。
 * 模型选择器（发送左侧，shadcn-vue Select）：选项 = (连接, 模型) 对，optgroup 按连接分组
 * （两个连接提供同款模型时由所选分组决定通道）；发送时才生效（载荷带 connectorId+modelId，
 * main 按次装配），运行中切换不影响在途 run。
 */
import { computed, onMounted } from 'vue'
import { ComposerPrimitiveInput, ComposerPrimitiveSend, ComposerPrimitiveCancel } from '@assistant-ui/vue'
import { SendHorizonal, Square } from 'lucide-vue-next'
import { useWorkspace } from '@/composables/useWorkspace'
import { useStageChat } from '@/composables/useStageChat'
import { useConnectors } from '@/composables/useConnectors'
import { Button, buttonVariants } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'

const { selectedSession } = useWorkspace()
const { state, sendError } = useStageChat()
const { enabledConnectors, selectedValue, select, providerLabel, ensureLoaded } = useConnectors()

/** 无会话 → composer 只读。运行中不锁输入（发送已切换为停止按钮）。 */
const blocked = computed(() => selectedSession.value === null)
const placeholder = computed(() => {
  if (selectedSession.value === null) return '先新建或选择一个会话…'
  return '向 agent 下达指令…'
})
/** 无可用连接 → 发送禁用（main 端同码 fail-fast 双保险）。 */
const sendBlocked = computed(() => selectedValue.value === null)

onMounted(() => {
  void ensureLoaded()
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
      :disabled="blocked"
    />
    <div class="flex items-center justify-end gap-2 px-3 pb-2.5">
      <!-- 模型选择器（发送时生效）：optgroup = 连接（名称（厂商）），选项 = 该连接的各模型 -->
      <Select
        :model-value="selectedValue ?? ''"
        :disabled="blocked || enabledConnectors.length === 0"
        @update:model-value="(v) => typeof v === 'string' && v !== '' && select(v)"
      >
        <SelectTrigger
          data-testid="model-selector"
          class="h-7 max-w-64 gap-1 rounded-md px-2 text-[11px]"
          :title="blocked ? undefined : '本次发送使用的模型连接（发送时生效）'"
        >
          <template v-if="enabledConnectors.length === 0">
            <span class="text-muted-foreground">未配置连接（设置 → 连接）</span>
          </template>
          <SelectValue v-else />
        </SelectTrigger>
        <SelectContent class="max-w-80">
          <SelectGroup v-for="c in enabledConnectors" :key="c.id">
            <SelectLabel class="truncate font-medium">{{ c.name }}（{{ providerLabel(c.providerId) }}）</SelectLabel>
            <SelectItem v-for="m in c.models" :key="m" :value="`${c.id}::${m}`" class="font-mono text-xs">
              {{ m }}
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <!-- 发送 / 停止互斥：运行中只显示停止，空闲只显示发送（isRunning 单源 = 自有 store） -->
      <ComposerPrimitiveSend
        v-if="!state.isRunning"
        data-testid="composer-send"
        :class="buttonVariants({ size: 'icon' })"
        class="size-7 rounded-md [&_svg]:size-3.5"
        title="发送"
        :disabled="sendBlocked"
      >
        <SendHorizonal class="size-3.5" />
      </ComposerPrimitiveSend>
      <ComposerPrimitiveCancel
        v-else
        data-testid="composer-cancel"
        :class="buttonVariants({ variant: 'outline', size: 'icon' })"
        class="size-7 rounded-md border-destructive/50 text-destructive hover:bg-destructive/10 [&_svg]:size-3"
        title="停止"
      >
        <Square class="size-3" />
      </ComposerPrimitiveCancel>
    </div>
  </div>
</template>
