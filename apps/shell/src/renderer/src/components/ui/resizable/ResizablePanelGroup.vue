<script setup lang="ts">
// 分栏容器：默认类 h-full w-full 撑满父级（父级须给确定高度），纵向组切 flex-col。
// class 从透传 props 剥离后与默认类合并（inheritAttrs 关闭防双应用）。
import type { HTMLAttributes } from 'vue'
import { computed } from 'vue'
import type { SplitterGroupProps } from 'reka-ui'
import { SplitterGroup } from 'reka-ui'
import { cn } from '@/lib/utils'

const props = defineProps<SplitterGroupProps & { class?: HTMLAttributes['class'] }>()

defineOptions({ inheritAttrs: false })

const delegatedProps = computed(() => {
  const { class: _ignored, ...rest } = props
  return rest
})
</script>

<template>
  <SplitterGroup
    data-slot="resizable-panel-group"
    v-bind="delegatedProps"
    :class="cn('flex h-full w-full data-[orientation=vertical]:flex-col', props.class)"
  >
    <slot />
  </SplitterGroup>
</template>
