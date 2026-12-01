<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import EmbedStage from './components/EmbedStage.vue'
import ProjectPanel from './components/ProjectPanel.vue'
import ChatPanel from './chat/components/ChatPanel.vue'
import ThreadList from './chat/components/ThreadList.vue'
import type { EmbedResult, ShellEvent } from '../../shared/ipc'

type Phase = 'idle' | 'launching' | 'embedded' | 'floating' | 'error'

const phase = ref<Phase>('idle')
const embedInfo = ref<EmbedResult | null>(null)
const floatingReason = ref<string | null>(null)
const errorMessage = ref<string | null>(null)
const exitNote = ref<string | null>(null)

const phaseLabel = computed(() => {
  switch (phase.value) {
    case 'idle':
      return '未运行'
    case 'launching':
      return '启动中…'
    case 'embedded':
      return '已收编'
    case 'floating':
      return '浮动窗口（降级）'
    case 'error':
      return '错误'
  }
})

const showStage = computed(() => phase.value === 'launching' || phase.value === 'embedded' || phase.value === 'floating')

function unwrapError(c: string, message: string): string {
  errorMessage.value = `${c}: ${message}`
  phase.value = 'error'
  return c
}

/** 启动并收编：无参 = 官方 demo（M0 回归）；带 projectId = 项目感知试玩（M3）。 */
async function start(payload?: { projectId: string }): Promise<void> {
  errorMessage.value = null
  floatingReason.value = null
  exitNote.value = null
  phase.value = 'launching'
  const res = await window.shell.embed(payload)
  if (res.c !== 0) {
    unwrapError(res.c, res.message)
    return
  }
  embedInfo.value = res.data
  if (res.data.mode === 'embedded') {
    phase.value = 'embedded'
  } else {
    // 官方同款降级：浮动窗口，Godot 继续运行
    phase.value = 'floating'
    floatingReason.value = res.data.reason
  }
}

function playProject(projectId: string): void {
  void start({ projectId })
}

async function stop(): Promise<void> {
  const res = await window.shell.release()
  if (res.c !== 0) {
    unwrapError(res.c, res.message)
    return
  }
  phase.value = 'idle'
  embedInfo.value = null
}

let unsubscribe: (() => void) | null = null

onMounted(() => {
  unsubscribe = window.shell.onShellEvent((ev: ShellEvent) => {
    if (ev.type === 'godot-exit') {
      exitNote.value = `Godot 进程已退出（pid=${ev.pid}, code=${ev.code === null ? '信号' : ev.code}）`
      phase.value = 'idle'
      embedInfo.value = null
    }
  })
  // M0 验收形态：启动即自动拉起 demo 并收编（AUTO_EMBED=0 时结构化报错展示）
  void start()
})

onBeforeUnmount(() => {
  unsubscribe?.()
})
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <span class="brand">anfogame</span>
      <span class="badge" :class="`badge--${phase}`">{{ phaseLabel }}</span>
      <span v-if="embedInfo" class="meta">pid={{ embedInfo.pid }}</span>
      <div class="spacer" />
      <button class="btn" :disabled="phase === 'launching'" @click="start()">启动 demo</button>
      <button class="btn btn--danger" :disabled="phase === 'idle' || phase === 'launching'" @click="stop">
        停止
      </button>
    </header>

    <div class="body">
      <aside class="projects-wrap">
        <ProjectPanel @play="playProject" />
      </aside>

      <main v-if="showStage" class="stage-wrap">
        <EmbedStage>
          <div v-if="phase === 'launching'" class="stage-hint">正在启动 Godot…</div>
          <div v-else-if="phase === 'floating'" class="stage-hint stage-hint--warn">
            收编失败（{{ floatingReason }}），已降级为浮动窗口
          </div>
        </EmbedStage>
      </main>

      <main v-else class="stage-wrap stage-wrap--empty">
        <div class="empty-hint">在左侧选项目点「试玩」，或点「启动 demo」运行官方 platformer demo</div>
      </main>

      <aside class="chat-wrap">
        <ThreadList />
        <ChatPanel />
      </aside>
    </div>

    <footer v-if="errorMessage || exitNote" class="statusbar">
      <span v-if="errorMessage" class="err">{{ errorMessage }}</span>
      <span v-if="exitNote">{{ exitNote }}</span>
    </footer>
  </div>
</template>

<style scoped>
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.projects-wrap {
  width: 280px;
  flex: 0 0 280px;
  border-right: 1px solid var(--anfo-border, #3c3c44);
  min-height: 0;
}
.stage-wrap {
  flex: 1;
  min-width: 0;
}
.chat-wrap {
  width: 360px;
  flex: 0 0 360px;
  border-left: 1px solid var(--anfo-border, #3c3c44);
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
