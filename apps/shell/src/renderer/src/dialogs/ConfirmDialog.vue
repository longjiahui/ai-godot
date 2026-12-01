<script setup lang="ts">
// 原型用确认对话框：演示 typed resolve + reject 流（SKILL.md Pattern 2/3）。
// overlay 点击空白处 = reject('dismiss')；纯前端样式交互，无任何真实副作用。
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'
import { onBeforeUnmount, onMounted } from 'vue'

defineProps<{
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}>()

const { resolve, reject } = useDialogContext<boolean>()

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') reject('dismiss')
}

onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

defineExpose<DialogExposed<boolean>>(createDialogExpose<boolean>())
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    @click.self="reject('dismiss')"
  >
    <div class="w-full max-w-sm rounded-md border border-border bg-card p-5 shadow-2xl">
      <h2 class="text-sm font-semibold tracking-wider text-card-foreground">
        {{ title ?? '确认' }}
      </h2>
      <p class="mt-3 text-xs leading-relaxed text-muted-foreground">{{ message }}</p>
      <div class="mt-5 flex justify-end gap-2">
        <button
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm border border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          @click="resolve(false)"
        >
          {{ cancelLabel ?? '取消' }}
        </button>
        <button
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm px-3 text-xs font-medium transition-colors"
          :class="
            danger
              ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
              : 'bg-primary text-primary-foreground hover:bg-primary/90'
          "
          @click="resolve(true)"
        >
          {{ confirmLabel ?? '确认' }}
        </button>
      </div>
    </div>
  </div>
</template>
