<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { alertVariants } from '.'

// 紧凑密度由调用方以 class 覆盖（px-2 py-1 text-[11px]）；基座保持官方默认规格。
const props = defineProps<{
  class?: HTMLAttributes['class']
  variant?: VariantProps<typeof alertVariants>['variant']
}>()
</script>

<template>
  <div role="alert" :class="cn(alertVariants({ variant }), props.class)">
    <slot />
  </div>
</template>
