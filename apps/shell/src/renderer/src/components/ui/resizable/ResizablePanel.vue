<script setup lang="ts">
// 分栏面板：纯透传件（尺寸百分比由 Group 控制），内容布局写在面板内包裹元素上。
import type { SplitterPanelProps } from 'reka-ui'
import { SplitterPanel } from 'reka-ui'

const props = defineProps<SplitterPanelProps>()
</script>

<template>
  <SplitterPanel data-slot="resizable-panel" v-bind="props">
    <slot />
  </SplitterPanel>
</template>
