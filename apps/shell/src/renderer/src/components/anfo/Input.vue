<script setup lang="ts">
// 受控输入框（anfo 定制层）：ui/input 生成件未声明 modelValue/emit（残缺手抄，官方 registry 版本
// 带 useVModel 桥接），v-model 落在它上面会整体退化——modelValue 变无意义 DOM attribute、
// onUpdate:modelValue 挂在原生 input 永不触发的事件上：ref → input 不回填、input → ref 不写回。
// 本组件按规则 2 以组合方式补全受控绑定：样式基类复用 ui/Input 单点（SSOT，不复制 class 串），
// 其余 attrs（id/placeholder/disabled/class…）经 Vue attrs 链式透传继续生效。
// isComposing 守卫等效内置 vModelText 指令：中文 IME 组合期间不写回 model，避免中间态污染
// （valid computed / nameTouched 逐键抖动），组合结束的 input 事件（isComposing=false）正常落值。
import { Input } from '@/components/ui/input'

const model = defineModel<string | number>()

function onInput(e: Event): void {
  if (e instanceof InputEvent && e.isComposing) return
  const value = (e.target as HTMLInputElement | null)?.value
  model.value = value ?? ''
}
</script>

<template>
  <Input :value="model" @input="onInput" />
</template>
