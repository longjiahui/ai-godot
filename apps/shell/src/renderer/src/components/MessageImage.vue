<script setup lang="ts">
/**
 * 图片附件 part：用户消息内缩略图（发送路径 objectURL 预览与快照回填 dataUrl 共用本渲染器）。
 * part 作用域由 MessagePrimitiveParts 的 #image slot 提供（s.part，类型 = aui MessagePartState
 * 的 image 分支：image=渲染源、filename=附件名）。
 * 点击查看大图属后续可选项（本期缩略 max-h-40；不引入放大器依赖）。
 */
import { computed } from 'vue'
import { useAuiState } from '@assistant-ui/vue'

const part = useAuiState((s) => s.part)

const src = computed(() => (part.value !== undefined && part.value.type === 'image' ? part.value.image : ''))
const alt = computed(() => {
  if (part.value === undefined || part.value.type !== 'image') return '图片附件'
  return typeof part.value.filename === 'string' && part.value.filename !== '' ? part.value.filename : '图片附件'
})
</script>

<template>
  <img
    v-if="src !== ''"
    :src="src"
    :alt="alt"
    :title="alt"
    loading="lazy"
    class="max-h-40 max-w-full rounded-sm ring-1 ring-inset ring-border select-none"
  />
</template>
