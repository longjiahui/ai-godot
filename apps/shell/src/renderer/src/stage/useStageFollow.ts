/**
 * useStageFollow：跟随 div 的 Vue 组合式入口（壳内唯一使用面，DOM 语义组装单点）。
 * 组件挂载即开始帧采样，卸载自动 stop；矩形变化经主进程 SetWindowPos 同步被收编窗口。
 */

import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { createElementFollower, type ElementFollower } from './stage-follow'
import type { StageRectReport } from '../../../shared/ipc'

export function useStageFollow(
  elRef: Ref<Element | null>,
  emit: (report: StageRectReport) => void
): void {
  let follower: ElementFollower | null = null

  onMounted(() => {
    follower = createElementFollower({
      target: () => elRef.value,
      emit,
      raf: (cb) => window.requestAnimationFrame(cb),
      cancelRaf: (handle) => window.cancelAnimationFrame(handle)
    })
  })

  onBeforeUnmount(() => {
    follower?.stop()
    follower = null
  })
}
