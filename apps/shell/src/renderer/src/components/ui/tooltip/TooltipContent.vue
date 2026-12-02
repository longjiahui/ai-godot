<script setup lang="ts">
import type { TooltipContentProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { computed } from 'vue'
import { TooltipContent, TooltipPortal } from 'reka-ui'
import { cn } from '@/lib/utils'

// 无 tailwindcss-animate 依赖（仓库未装）：不做进场动画，静止出现。
// 视觉走 popover 令牌（描边浅底）而非官方 primary 实底——Lyra 密集 UI 中实底过重。
const props = withDefaults(
  defineProps<TooltipContentProps & { class?: HTMLAttributes['class'] }>(),
  { sideOffset: 4 },
)

const delegatedProps = computed(() => {
  const { class: _, ...delegated } = props
  return delegated
})
</script>

<template>
  <TooltipPortal>
    <TooltipContent
      v-bind="delegatedProps"
      :class="cn(
        'z-50 max-w-64 rounded-md border border-border bg-popover px-2 py-1 text-[11px] leading-4 text-popover-foreground shadow-md',
        props.class,
      )"
    >
      <slot />
    </TooltipContent>
  </TooltipPortal>
</template>
