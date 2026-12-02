<script setup lang="ts">
// 原型用确认对话框：演示 typed resolve + reject 流（SKILL.md Pattern 2/3）。
// 面板基座 = ui/dialog（reka 承担焦点陷阱/滚动锁/Escape/遮罩关闭，统一映射 reject('dismiss')；
// X 关闭钮经 hide-close 隐藏——交互面保持「取消/确认/Escape/遮罩」）。
import { ref } from 'vue'
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

defineProps<{
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}>()

const { resolve, reject } = useDialogContext<boolean>()

// 挂载即开；reka Dialog 的 Esc / 遮罩点击 → update:open(false) → reject
const open = ref(true)
function onOpenChange(next: boolean): void {
  if (!next) reject('dismiss')
}

defineExpose<DialogExposed<boolean>>(createDialogExpose<boolean>())
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent hide-close class="w-full max-w-sm gap-0 p-5">
      <DialogTitle class="text-sm font-semibold tracking-wider text-card-foreground">
        {{ title ?? '确认' }}
      </DialogTitle>
      <DialogDescription class="mt-3 text-xs leading-relaxed text-muted-foreground">
        {{ message }}
      </DialogDescription>
      <div class="mt-5 flex justify-end gap-2">
        <Button
          variant="outline"
          class="h-8 min-w-20 px-3 text-xs text-muted-foreground"
          @click="resolve(false)"
        >
          {{ cancelLabel ?? '取消' }}
        </Button>
        <Button
          :variant="danger ? 'destructive' : 'default'"
          class="h-8 min-w-20 px-3 text-xs"
          @click="resolve(true)"
        >
          {{ confirmLabel ?? '确认' }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
