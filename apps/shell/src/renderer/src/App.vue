<script setup lang="ts">
// 原型画布：项目侧栏 + 舞台占位。仅交互与前端样式（零功能）。
import { AuiProvider } from '@assistant-ui/vue'
import FileManager from '@/components/FileManager.vue'
import ProjectsSidebar from '@/components/ProjectsSidebar.vue'
import StageMessages from '@/components/StageMessages.vue'
import StagePromptInput from '@/components/StagePromptInput.vue'
import { useProjects } from '@/composables/useProjects'
import { useStageChat } from '@/composables/useStageChat'

const { selectedSession, selectedProject } = useProjects()
const { config } = useStageChat()
</script>

<template>
  <div class="flex h-full flex-col bg-background text-foreground">
    <div class="flex min-h-0 flex-1">
      <ProjectsSidebar class="w-64 flex-none" />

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
          <p class="text-center text-xs text-muted-foreground">在左侧展开项目，选择一个会话</p>
        </div>
      </main>

      <!-- 右侧板块：文件管理器（左树 + 右预览 Stage） -->
      <FileManager />
    </div>
  </div>
</template>
