<script setup lang="ts">
/**
 * 全局项目选择器（左列顶部，SessionSidebar 上方）：显示当前选中项目（名称 + 路径尾段）；
 * 点击打开 ProjectSelectDialog（列表 + CRUD + 点击切换）。无选中显示占位提示。
 */
import { computed } from 'vue'
import { ChevronDown, FolderOpen } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { useProjects } from '@/composables/useProjects'

const { selectedProject, loadingProjects } = useProjects()

const pathTail = computed(() => {
  const p = selectedProject.value
  if (p === null) return null
  const segs = p.path.split(/[\\/]/).filter((s) => s !== '')
  return segs.slice(-2).join('\\')
})

async function open(): Promise<void> {
  await dialogs.ProjectSelectDialog({})
}
</script>

<template>
  <button
    data-testid="project-selector"
    class="flex w-full flex-none items-center gap-2 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent/50 disabled:cursor-default disabled:opacity-70"
    :disabled="loadingProjects"
    :title="selectedProject === null ? '选择项目' : selectedProject.path"
    @click="open"
  >
    <FolderOpen class="size-3.5 flex-none text-muted-foreground" aria-hidden="true" />
    <span class="min-w-0 flex-1">
      <span v-if="selectedProject !== null" class="block truncate text-[13px] font-semibold leading-5">
        {{ selectedProject.name }}
      </span>
      <span v-else class="block text-[13px] leading-5 text-muted-foreground">未选择项目</span>
      <span v-if="pathTail !== null" class="path-tail block truncate text-[10px] leading-4 text-muted-foreground/80">
        {{ pathTail }}
      </span>
    </span>
    <ChevronDown class="size-3 flex-none text-muted-foreground" aria-hidden="true" />
  </button>
</template>
