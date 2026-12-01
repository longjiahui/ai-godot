<script setup lang="ts">
import { ref } from 'vue'
import { useStageFollow } from '../stage/useStageFollow'

/**
 * 收编占位舞台：Godot 子窗口的宿主矩形。
 * 跟随接口（唯一入口）：useStageFollow 对本元素做帧对齐采样，矩形变化即上报主进程
 * （streamId+seq 单调，latest-wins；尺寸/位置/滚动/动画一律被覆盖）。
 * 最小尺寸规则单点在主进程（geometry.isStageRectUsable），renderer 只如实上报。
 */
const el = ref<Element | null>(null)
useStageFollow(el, (report) => window.shell.setStageRect(report))
</script>

<template>
  <div ref="el" class="embed-stage">
    <slot />
  </div>
</template>

<style scoped>
.embed-stage {
  position: relative;
  flex: 1;
  overflow: hidden;
  background: #000;
}

.stage-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8fa3b8;
  font-size: 14px;
  pointer-events: none;
}

.stage-hint--warn {
  color: #e8b64c;
}
</style>
