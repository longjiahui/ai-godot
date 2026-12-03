<script setup lang="ts">
// 分隔拖拽条：默认 1px bg-border 线 + after 伪元素外扩命中区（横向组左右各一档、
// 纵向组上下各一档），方向随所属 Group 自动切换；focus ring 高亮；键盘可达（方向键调整）。
// withHandle = 居中把手视觉；自定义把手用默认插槽替换。
import type { HTMLAttributes } from 'vue'
import { computed } from 'vue'
import type { SplitterResizeHandleEmits, SplitterResizeHandleProps } from 'reka-ui'
import { SplitterResizeHandle, useForwardPropsEmits } from 'reka-ui'
import { cn } from '@/lib/utils'

const props = defineProps<SplitterResizeHandleProps & { class?: HTMLAttributes['class']; withHandle?: boolean }>()

const emits = defineEmits<SplitterResizeHandleEmits>()

const delegatedProps = computed(() => {
  const { class: _ignored, withHandle: _withHandleIgnored, ...rest } = props
  return rest
})
const forwarded = useForwardPropsEmits(delegatedProps, emits)
</script>

<template>
  <SplitterResizeHandle
    data-slot="resizable-handle"
    v-bind="forwarded"
    :class="
      cn(
        'bg-border focus-visible:ring-ring relative flex w-px items-center justify-center after:absolute after:inset-y-0 after:left-0 after:w-1 after:-translate-x-px focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-offset-1 focus-visible:ring-offset-background data-[orientation=vertical]:h-px data-[orientation=vertical]:w-full data-[orientation=vertical]:after:left-0 data-[orientation=vertical]:after:h-1 data-[orientation=vertical]:after:w-full data-[orientation=vertical]:after:-translate-y-px [&[data-orientation=vertical]>div]:rotate-90',
        props.class
      )
    "
  >
    <slot v-if="props.withHandle">
      <div class="bg-border z-10 flex h-4 w-3 items-center justify-center rounded-sm border bg-background">
        <div class="bg-border z-10 h-1/2 w-[2px] rounded-full" />
      </div>
    </slot>
  </SplitterResizeHandle>
</template>
