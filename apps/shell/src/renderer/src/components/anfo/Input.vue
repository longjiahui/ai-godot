<script setup lang="ts">
// 受控输入框（anfo 定制层）：ui/input 的 modelValue 由官方 useVModel(passive) 桥接。
// 关键：必须经 modelValue prop 传入初值——把模型挂到 :value（原生 attr）时，ui/input 内部
// v-model 的 vModelText mounted 会以 undefined 回写 el.value，初值被清空（编辑对话框回填失败的根因）。
// 其余 attrs（id/placeholder/disabled/class…）经 Vue attrs 链式透传继续生效；IME 组合期由
// 原生 v-model（vModelText 的 isComposing 守卫）拦截，不经本层。
import { Input } from '@/components/ui/input'

const model = defineModel<string | number>()
</script>

<template>
  <Input v-model="model" />
</template>
