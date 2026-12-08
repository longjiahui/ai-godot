<script setup lang="ts">
// 品牌 mark（手柄 + 火花）：几何 SSOT = scripts/gen-icon.mjs，本组件仅引用其导出的 logo.svg。
// 固定品牌色烘焙在 SVG 内（<img> 无法取 currentColor），故以图片形式渲染，避免几何二次复制漂移。
import logoUrl from '@/assets/logo.svg'
</script>

<template>
  <img :src="logoUrl" alt="AnfoGame" class="size-4 flex-none select-none" draggable="false" />
</template>
