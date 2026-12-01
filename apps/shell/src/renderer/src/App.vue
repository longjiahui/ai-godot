<script setup lang="ts">
// 壳主布局：左列（ProjectSelector + SessionSidebar）｜ 舞台（agent chat）｜ 右侧（GamePreview 实机预览）。
// 全局单源 = useProjects（selectedProjectId 驱动会话列表 / GamePreview / chat）；
// 启动装配 init()：装载项目 → 恢复持久选中（推送 gateway）→ 装载会话。
import { onMounted } from 'vue'
import { AuiProvider } from '@assistant-ui/vue'
import GamePreview from '@/components/GamePreview.vue'
import ProjectSelector from '@/components/ProjectSelector.vue'
import SessionSidebar from '@/components/SessionSidebar.vue'
import StageMessages from '@/components/StageMessages.vue'
import StagePromptInput from '@/components/StagePromptInput.vue'
import { useProjects } from '@/composables/useProjects'
import { useStageChat } from '@/composables/useStageChat'

const { selectedSession, selectedProject, init } = useProjects()
const { config } = useStageChat()

onMounted(() => {
  void init().catch(() => {
    // 装载失败：lastError 已带结构化信息（侧栏横幅展示），不阻塞壳渲染
  })
})
</script>

<template>
  <div class="flex h-full flex-col bg-background text-foreground">
    <div class="flex min-h-0 flex-1">
      <!-- 左列：项目选择器（上） + 会话侧栏（下），同列同宽 -->
      <div class="flex w-64 flex-none flex-col border-r border-border bg-card/40">
        <ProjectSelector />
        <SessionSidebar />
      </div>

      <!-- 舞台整体 = 一整块背景（dark #0B0F14 / light #f5f7fa，随令牌） -->
      <main class="flex min-w-0 flex-1 flex-col bg-background">
        <template v-if="selectedSession">
          <div class="px-6 pb-3 pt-4 text-[11px] text-muted-foreground">
            当前会话：<span class="text-foreground">
              {{ selectedProject?.name }} / {{ selectedSession.title }}
            </span>
          </div>
          <!-- key = session id：切换会话强制重建 stage 子树（composer/滚动/渲染态全部全新） -->
          <AuiProvider :key="selectedSession.id" :config="config">
            <StageMessages />
            <StagePromptInput />
          </AuiProvider>
        </template>
        <div v-else class="flex flex-1 items-center justify-center p-6">
          <p class="text-center text-xs text-muted-foreground">在左侧选择项目与会话</p>
        </div>
      </main>

      <!-- 右侧板块：实机游戏预览（Play/Stop 互斥 + 实机 stage，目标 = 全局选中项目） -->
      <GamePreview />
    </div>
  </div>
</template>
