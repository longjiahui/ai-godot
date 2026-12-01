<script setup lang="ts">
/**
 * 实机游戏预览（右侧板块）：Play / Stop 互斥，下方为实机 stage。
 * 真实接线 = main 进程 embed 通道（官方 --wid 收编，PLAN §M0 机制）：
 * - Play = 收编「全局选中项目」（无选中禁用）；运行态与选中解耦（切换项目不打断，Stop/删项目/壳退出才终止）；
 * - stage div 经 useStageFollow 帧采样上报矩形（streamId+seq 单调），主进程 SetWindowPos 跟随；
 * - floating = 官方同款降级（Godot 继续运行，展示降级原因）；godot-exit 事件回 idle；
 * - 组件卸载自动 release（防孤儿窗口）；embed 幂等（重入先停旧实例，主进程保证）。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { Play, Square, TriangleAlert } from 'lucide-vue-next'
import { useStageFollow } from '@/stage/useStageFollow'
import { ShellError, useProjects } from '@/composables/useProjects'
import type { ShellEvent } from '../../../shared/ipc'

type Phase = 'idle' | 'launching' | 'embedded' | 'floating' | 'error'

const { selectedProject, runningThreadId, switchBlocked } = useProjects()

const phase = ref<Phase>('idle')
const floatingReason = ref<string | null>(null)
const errorMsg = ref<string | null>(null)

const el = ref<Element | null>(null)
useStageFollow(el, (report) => window.shell.setStageRect(report))

const canPlay = computed(() => selectedProject.value !== null && phase.value === 'idle' && !switchBlocked.value)
const showStage = computed(() => phase.value === 'launching' || phase.value === 'embedded' || phase.value === 'floating')

let unsubscribe: (() => void) | null = null
unsubscribe = window.shell.onShellEvent((ev: ShellEvent) => {
  if (ev.type === 'godot-exit') {
    phase.value = 'idle'
    floatingReason.value = null
    if (runningThreadId.value === null) return
  }
})

async function play(): Promise<void> {
  const project = selectedProject.value
  if (project === null || phase.value !== 'idle') return
  errorMsg.value = null
  floatingReason.value = null
  phase.value = 'launching'
  try {
    const res = await window.shell.embed({ projectId: project.id })
    if (res.c !== 0) throw new ShellError(res.c, res.message)
    if (res.data.mode === 'embedded') {
      phase.value = 'embedded'
    } else {
      // 官方同款降级：浮动窗口，Godot 继续运行
      phase.value = 'floating'
      floatingReason.value = res.data.reason
    }
  } catch (e) {
    phase.value = 'error'
    errorMsg.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  }
}

async function stop(): Promise<void> {
  if (phase.value === 'idle') return
  const prev = phase.value
  phase.value = 'idle'
  floatingReason.value = null
  const res = await window.shell.release()
  if (res.c !== 0) {
    // E_NOT_EMBEDDED（godot 已自退）等回落态无害；其余恢复原相位并结构化展示
    if (res.c !== 'E_NOT_EMBEDDED') {
      phase.value = prev
      errorMsg.value = `${res.c}: ${res.message}`
      return
    }
  }
  errorMsg.value = null
}

onBeforeUnmount(() => {
  unsubscribe?.()
  // 卸载自动 release（防孤儿收编窗口；fire-and-forget——进程退出路径主进程兜底）
  if (phase.value === 'embedded' || phase.value === 'floating' || phase.value === 'launching') {
    void window.shell.release()
  }
})
</script>

<template>
  <aside class="flex w-[400px] flex-none flex-col border-l border-border bg-card/40">
    <!-- 头部：标题居左，Play / Stop 互斥 toggle 居右 -->
    <div class="flex flex-none items-center justify-between p-3">
      <span class="text-[11px] font-medium text-muted-foreground">实机预览</span>
      <button
        v-if="phase === 'idle' || phase === 'error'"
        data-testid="preview-play"
        class="inline-flex size-7 items-center justify-center rounded-sm bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="!canPlay"
        :title="selectedProject === null ? '先选择项目' : switchBlocked ? '会话运行中' : '开始运行'"
        @click="play"
      >
        <Play class="size-3.5" />
      </button>
      <button
        v-else
        data-testid="preview-stop"
        class="inline-flex size-7 items-center justify-center rounded-sm border border-destructive/50 text-destructive transition-colors hover:bg-destructive/10"
        title="停止"
        @click="stop"
      >
        <Square class="size-3" />
      </button>
    </div>

    <!-- 实机 stage：被收编窗口的宿主矩形（唯一跟随入口 = useStageFollow 本元素帧采样） -->
    <div class="mx-3 mb-3 min-h-0 flex-1 overflow-hidden rounded-sm bg-black">
      <div v-if="!showStage" ref="el" class="flex h-full items-center justify-center p-6">
        <p class="text-center text-xs text-muted-foreground">
          <template v-if="phase === 'error'">
            <TriangleAlert class="mr-1 inline size-3 align-[-2px] text-destructive" />
            {{ errorMsg }}
          </template>
          <template v-else-if="selectedProject === null">选择项目后 Play 开始实机运行</template>
          <template v-else>
            <Play class="mr-1 inline size-3 align-[-2px]" />
            Play 开始「{{ selectedProject.name }}」实机运行
          </template>
        </p>
      </div>
      <!-- 收编态：占位 div 挂载（Godot owned 窗口由主进程对齐此矩形）；hint 覆盖层 pointer-events 关闭 -->
      <div v-else ref="el" class="relative h-full">
        <div
          v-if="phase === 'launching' || phase === 'floating'"
          class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2"
        >
          <span v-if="phase === 'launching'" class="flex items-center gap-2 text-xs text-foreground">
            <span class="size-2 animate-pulse rounded-full bg-chart-2 motion-reduce:animate-none" />
            正在启动实机…
          </span>
          <p v-else class="px-4 text-center text-[11px] leading-4 text-chart-3">
            收编失败，已降级浮动窗口（Godot 继续运行）：{{ floatingReason }}
          </p>
        </div>
      </div>
    </div>
  </aside>
</template>
