<script setup lang="ts">
/**
 * 文件管理器（原型，当前未挂载——第三列由 GamePreview 占位；保留待接真实 fs 面）：
 * 左 = 全局选中项目的文件树（mock，切换项目即重建）；右 = 预览 Stage（暂未集成，占位）。
 */
import { computed, ref } from 'vue'
import { useProjects } from '@/composables/useProjects'
import { buildMockTree, countFiles } from '@/composables/useFileManager'
import FileTreeItem from '@/components/file-manager/FileTreeItem.vue'
import type { FileNode } from '@/composables/useFileManager'

const { selectedProject } = useProjects()

const tree = computed(() => (selectedProject.value ? buildMockTree(selectedProject.value) : []))
const fileCount = computed(() => countFiles(tree.value))

const selectedFile = ref<FileNode | null>(null)

function onSelect(node: FileNode): void {
  selectedFile.value = node
}
</script>

<template>
  <aside class="flex w-[400px] flex-none border-l border-border bg-card/40">
    <!-- 左：文件树（跟随全局选中项目） -->
    <div class="flex min-h-0 w-56 flex-none flex-col">
      <div class="p-3 text-[11px] font-medium text-muted-foreground">
        文件 · {{ selectedProject?.name ?? '—' }} · {{ fileCount }}
      </div>
      <div
        v-if="selectedProject"
        :key="selectedProject.id"
        class="min-h-0 flex-1 overflow-y-auto pb-1"
      >
        <FileTreeItem
          v-for="node in tree"
          :key="node.path"
          :node="node"
          :depth="0"
          :selected-path="selectedFile?.path ?? null"
          @select="onSelect"
        />
      </div>
      <div v-else class="flex-1 px-3 py-8 text-[11px] leading-relaxed text-muted-foreground">
        选择项目后显示项目文件
      </div>
    </div>

    <!-- 右：预览 Stage（暂未集成） -->
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <template v-if="selectedFile">
        <div class="path-tail px-3 pb-1 pt-3 text-[10px] text-muted-foreground/80">
          <span class="text-foreground">{{ selectedFile.name }}</span>
          {{ selectedFile.path }}
        </div>
        <div class="flex flex-1 items-center justify-center p-6">
          <p class="text-center text-xs text-muted-foreground">文件预览即将集成</p>
        </div>
      </template>
      <div v-else class="flex flex-1 items-center justify-center p-6">
        <p class="text-center text-xs text-muted-foreground">选择文件以预览</p>
      </div>
    </div>
  </aside>
</template>
