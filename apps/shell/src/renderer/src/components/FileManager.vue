<script setup lang="ts">
/**
 * 文件管理器（原型，当前未挂载——第三列由 GamePreview 占位；保留待接真实 fs 面）。
 * 左 = 项目的文件树（mock，真实实现 = gateway fs 面在路径监禁内读取）；右 = 预览 Stage 占位。
 * 项目名由宿主传入（workspace 绑定项目；launcher 不挂载本组件）。
 */
import { computed, ref } from 'vue'
import { buildMockTree, countFiles } from '@/composables/useFileManager'
import FileTreeItem from '@/components/file-manager/FileTreeItem.vue'
import type { FileNode } from '@/composables/useFileManager'

const props = defineProps<{ projectName?: string }>()

const tree = computed(() => (props.projectName !== undefined && props.projectName !== '' ? buildMockTree({ name: props.projectName }) : []))
const fileCount = computed(() => countFiles(tree.value))

const selectedFile = ref<FileNode | null>(null)

function onSelect(node: FileNode): void {
  selectedFile.value = node
}
</script>

<template>
  <aside class="flex w-[400px] flex-none border-l border-border bg-card/40">
    <!-- 左：文件树 -->
    <div class="flex min-h-0 w-56 flex-none flex-col">
      <div class="p-3 text-[11px] font-medium text-muted-foreground">
        文件 · {{ projectName ?? '—' }} · {{ fileCount }}
      </div>
      <div
        v-if="projectName !== undefined && projectName !== ''"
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
