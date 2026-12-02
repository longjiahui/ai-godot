<script setup lang="ts">
import type { TooltipRootEmits, TooltipRootProps } from 'reka-ui'
import { TooltipProvider, TooltipRoot, useForwardPropsEmits } from 'reka-ui'

// 与官方形态的唯一偏差：Provider 内嵌在 Root 外层（不要求调用方包 TooltipProvider，
// 每个 Tooltip 自包含）；延迟 300ms 比默认 700ms 更贴合桌面工具密度。
const props = defineProps<TooltipRootProps>()
const emits = defineEmits<TooltipRootEmits>()

const forwarded = useForwardPropsEmits(props, emits)
</script>

<template>
  <TooltipProvider :delay-duration="300">
    <TooltipRoot v-bind="forwarded">
      <slot />
    </TooltipRoot>
  </TooltipProvider>
</template>
