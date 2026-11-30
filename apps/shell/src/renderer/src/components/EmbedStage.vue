<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * 收编占位舞台：Godot 子窗口的宿主矩形。
 * ResizeObserver 持续把本元素矩形（DIP）上报主进程，由其 SetWindowPos 同步被收编窗口。
 */
const el = ref<HTMLDivElement | null>(null)
let observer: ResizeObserver | null = null

function report(): void {
  const node = el.value
  if (!node || !node.isConnected) return
  const r = node.getBoundingClientRect()
  // 折叠态不上报，避免把游戏窗口压成 0×0（主进程同样有 16px 下限兜底）
  if (r.width < 16 || r.height < 16) return
  window.shell.setStageRect({ x: r.x, y: r.y, width: r.width, height: r.height })
}

onMounted(() => {
  observer = new ResizeObserver(report)
  if (el.value) observer.observe(el.value)
  window.addEventListener('resize', report)
  report()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', report)
})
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
