<script setup lang="ts">
/**
 * 舞台底部 prompt 输入条：assistant-ui Vue 绑定 composer。
 * 运行时来自模块单例 useStageChat（与 StageMessages 共享同一线程）；
 * App 级 AuiProvider 提供作用域。发送 / 停止互斥（isRunning 单源 = 自有 store）。
 * 模型选择器（发送左侧，shadcn-vue Select）：选项 = (连接, 模型) 对，optgroup 按连接分组
 * （两个连接提供同款模型时由所选分组决定通道）；发送时才生效（载荷带 connectorId+modelId，
 * main 按次装配），运行中切换不影响在途 run。目录内 vision 模型带图片角标；
 * 有附件且所选模型目录标注无视觉 → 非阻塞警告（标注可能过时，非硬门控）。
 * 图片附件三入口：Paperclip 按钮（文件选择）、拖拽到输入区、Ctrl+V 粘贴截图；
 * 暂存区 = useStageChat.attachments（模块单源，发送路径消费后清空）；
 * 前置校验镜像 main 规则（CHAT_IMAGE_LIMITS 共源，双保险；main 嗅探校验是权威）。
 * v1 约束：发送仍需非空文本（aui composer 空输入门控；纯图消息契约层支持、UI 不开放）。
 */
import { computed, onMounted, ref } from 'vue'
import { ComposerPrimitiveInput, ComposerPrimitiveSend, ComposerPrimitiveCancel } from '@assistant-ui/vue'
import { Image as ImageIcon, Paperclip, SendHorizonal, Square, TriangleAlert, X } from 'lucide-vue-next'
import { CHAT_IMAGE_LIMITS } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/composables/useWorkspace'
import { useStageChat } from '@/composables/useStageChat'
import { useConnectors } from '@/composables/useConnectors'
import { Button, buttonVariants } from '@/components/ui/button'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const { selectedSession } = useWorkspace()
const { state, sendError, attachments, attachError, addFiles, removeAttachment } = useStageChat()
const { enabledConnectors, providers, selectedValue, selectedPair, select, providerLabel, visionOf, ensureLoaded } = useConnectors()

/** 无会话 → composer 只读。运行中不锁输入（发送已切换为停止按钮）。 */
const blocked = computed(() => selectedSession.value === null)
const placeholder = computed(() => {
  if (selectedSession.value === null) return '先新建或选择一个会话…'
  return '向 agent 下达指令…'
})
/** 无可用连接 → 发送禁用（main 端同码 fail-fast 双保险）。 */
const sendBlocked = computed(() => selectedValue.value === null)
/** 附件存在且所选模型目录标注无视觉 → 非阻塞警告（目录外/未知模型不提示）。 */
const visionWarn = computed(() => attachments.value.length > 0 && visionOf(selectedPair.value) === false)

/** 选择器行内角标：目录内模型按 vision 标注（customModels 自填不标）。 */
function modelHasVision(providerId: string, modelId: string): boolean {
  return providers.value.find((p) => p.id === providerId)?.models.find((m) => m.id === modelId)?.vision ?? false
}

/* ----------------------------- 图片附件三入口 ----------------------------- */

const fileInput = ref<HTMLInputElement | null>(null)

const ACCEPT = CHAT_IMAGE_LIMITS.mimeWhitelist.join(',')

/** 文件选择（input[type=file]；accept 已限白名单，同名重选仍需清 value）。 */
function onPick(e: Event): void {
  const input = e.target as HTMLInputElement
  const files = input.files
  if (files !== null && files.length > 0) void addFiles(Array.from(files))
  input.value = ''
}

/** 拖拽：只认图片类条目（type/扩展名判定），非图片拖入静默忽略（非附件意图不弹错）。 */
function onDrop(e: DragEvent): void {
  const files = e.dataTransfer?.files
  if (files === undefined || files.length === 0) return
  const images = Array.from(files).filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(f.name))
  if (images.length === 0) return
  void addFiles(images)
}

/** 粘贴：剪贴板含图片文件才接管（preventDefault 防把占位内容粘进输入框）；纯文本粘贴不拦截。 */
function onPaste(e: ClipboardEvent): void {
  const items = e.clipboardData?.items
  if (items === undefined) return
  const files: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile()
      if (f !== null) files.push(f)
    }
  }
  if (files.length === 0) return
  e.preventDefault()
  void addFiles(files)
}

onMounted(() => {
  void ensureLoaded()
})
</script>

<template>
  <div class="flex flex-none flex-col border-t bg-card" @dragover.prevent @drop.prevent="onDrop">
    <Alert
      v-if="sendError !== null"
      data-testid="stage-send-error"
      variant="destructive"
      class="mx-3 mb-1 w-auto min-w-0 rounded-md px-2 py-1 text-[11px] [overflow-wrap:anywhere]"
    >
      {{ sendError.code }}：{{ sendError.message }}
    </Alert>

    <!-- 附件暂存条（发送前预览/移除；发送即被消费清空；预览源 = dataUrl，与载荷同串——CSP img-src 不放行 blob:） -->
    <div v-if="attachments.length > 0" data-testid="composer-attachments" class="flex flex-wrap gap-1.5 px-3 pt-2">
      <div v-for="a in attachments" :key="a.key" class="relative">
        <img
          :src="a.dataUrl"
          :alt="a.name"
          :title="a.name"
          class="size-11 rounded-sm object-cover ring-1 ring-inset ring-border"
        />
        <button
          type="button"
          :aria-label="`移除附件 ${a.name}`"
          class="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-background text-foreground shadow-sm ring-1 ring-border hover:text-destructive"
          @click="removeAttachment(a.key)"
        >
          <X class="size-2.5" />
        </button>
      </div>
      <span class="self-center text-[10px] text-muted-foreground select-none">{{ attachments.length }}/{{ CHAT_IMAGE_LIMITS.maxCount }}</span>
    </div>
    <p v-if="attachError !== null" data-testid="composer-attach-error" class="px-3 pb-0.5 pt-1 text-[11px] text-destructive">
      {{ attachError }}
    </p>
    <p
      v-if="visionWarn"
      data-testid="composer-vision-warn"
      class="flex items-center gap-1 px-3 pb-0.5 pt-1 text-[11px] text-amber-600 dark:text-amber-400"
    >
      <TriangleAlert class="size-3 flex-none" aria-hidden="true" />
      当前模型不支持视觉输入，发送可能报错或图片被忽略
    </p>

    <div @paste="onPaste">
      <ComposerPrimitiveInput
        data-testid="composer-input"
        class="max-h-32 w-full resize-none bg-transparent px-3 py-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        :placeholder="placeholder"
        :disabled="blocked"
      />
    </div>
    <div class="flex items-center justify-end gap-2 px-3 pb-2.5">
      <!-- 附件入口（文件选择；拖拽与粘贴见根容器/输入区事件） -->
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            variant="ghost"
            data-testid="composer-attach"
            class="size-7 rounded-md [&_svg]:size-3.5"
            :disabled="blocked"
            @click="() => fileInput?.click()"
          >
            <Paperclip aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>添加图片（选择 / 拖拽 / 粘贴；PNG/JPEG/GIF/WEBP，最多 4 张）</TooltipContent>
      </Tooltip>
      <input ref="fileInput" type="file" :accept="ACCEPT" multiple class="hidden" @change="onPick" />
      <!-- 模型选择器（发送时生效）：optgroup = 连接（名称（厂商）），选项 = 该连接的各模型（vision 角标） -->
      <Select
        :model-value="selectedValue ?? ''"
        :disabled="blocked || enabledConnectors.length === 0"
        @update:model-value="(v) => typeof v === 'string' && v !== '' && select(v)"
      >
        <Tooltip>
          <TooltipTrigger as-child>
            <SelectTrigger
              data-testid="model-selector"
              class="h-7 max-w-64 gap-1 rounded-md px-2 text-[11px]"
            >
              <template v-if="enabledConnectors.length === 0">
                <span class="text-muted-foreground">未配置连接（设置 → 连接）</span>
              </template>
              <SelectValue v-else />
            </SelectTrigger>
          </TooltipTrigger>
          <TooltipContent>本次发送使用的模型连接（发送时生效）</TooltipContent>
        </Tooltip>
        <SelectContent class="max-w-80">
          <SelectGroup v-for="c in enabledConnectors" :key="c.id">
            <SelectLabel class="truncate font-medium">{{ c.name }}（{{ providerLabel(c.providerId) }}）</SelectLabel>
            <SelectItem v-for="m in c.models" :key="m" :value="`${c.id}::${m}`" class="font-mono text-xs">
              <span class="flex items-center gap-1.5">
                {{ m }}
                <ImageIcon
                  v-if="modelHasVision(c.providerId, m)"
                  class="size-3 flex-none text-muted-foreground"
                  aria-hidden="true"
                />
              </span>
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <!-- 发送 / 停止互斥：运行中只显示停止，空闲只显示发送（isRunning 单源 = 自有 store） -->
      <Tooltip v-if="!state.isRunning">
        <TooltipTrigger as-child>
          <ComposerPrimitiveSend
            data-testid="composer-send"
            :class="cn(buttonVariants({ size: 'icon' }), 'size-7 rounded-md [&_svg]:size-3.5')"
            :disabled="sendBlocked"
          >
            <SendHorizonal class="size-3.5" />
          </ComposerPrimitiveSend>
        </TooltipTrigger>
        <TooltipContent>发送</TooltipContent>
      </Tooltip>
      <Tooltip v-else>
        <TooltipTrigger as-child>
          <ComposerPrimitiveCancel
            data-testid="composer-cancel"
            :class="cn(buttonVariants({ variant: 'outline', size: 'icon' }), 'size-7 rounded-md border-destructive/50 text-destructive hover:bg-destructive/10 [&_svg]:size-3')"
          >
            <Square class="size-3" />
          </ComposerPrimitiveCancel>
        </TooltipTrigger>
        <TooltipContent>停止</TooltipContent>
      </Tooltip>
    </div>
  </div>
</template>
