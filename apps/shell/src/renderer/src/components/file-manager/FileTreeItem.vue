<script setup lang="ts">
/**
 * 文件树节点（递归）：目录 = 点击折叠/展开；文件 = 点击选中（选中态与 sessions 行同语言）。
 * 缩进按深度 16px 递进（内联 style，避免动态 Tailwind 类被扫描丢弃）。
 * 默认展开规则：根层目录展开、更深层收起。
 */
import { computed, ref } from 'vue'
import { ChevronRight, File, Folder, FolderOpen } from 'lucide-vue-next'
import type { FileNode } from '@/composables/useFileManager'

const props = defineProps<{
  node: FileNode
  depth: number
  selectedPath: string | null
}>()

const emit = defineEmits<{ select: [node: FileNode] }>()

const isDir = computed(() => props.node.type === 'dir')
const expanded = ref(props.depth < 1)
const selected = computed(() => props.selectedPath === props.node.path)

function onClick(): void {
  if (isDir.value) expanded.value = !expanded.value
  else emit('select', props.node)
}
</script>

<template>
  <div>
    <div
      class="group/ft relative flex cursor-pointer items-center gap-2 py-1.5 pr-3 text-left transition-colors hover:bg-accent/50"
      :class="selected ? 'bg-accent text-accent-foreground' : ''"
      :style="{ paddingLeft: `${12 + depth * 16}px` }"
      role="button"
      tabindex="0"
      @click="onClick"
      @keydown.enter="onClick"
    >
      <span
        v-if="selected"
        class="absolute inset-y-0.5 left-0 w-0.5 bg-primary"
        aria-hidden="true"
      />
      <template v-if="isDir">
        <ChevronRight
          class="size-3 flex-none text-muted-foreground transition-transform"
          :class="expanded ? 'rotate-90' : ''"
          aria-hidden="true"
        />
        <FolderOpen v-if="expanded" class="size-3.5 flex-none text-muted-foreground" />
        <Folder v-else class="size-3.5 flex-none text-muted-foreground" />
        <span class="truncate text-[11px] leading-4">{{ node.name }}</span>
      </template>
      <template v-else>
        <!-- 占位与目录 chevron 对齐 -->
        <span class="size-3 flex-none" aria-hidden="true" />
        <File class="size-3.5 flex-none text-muted-foreground/70" />
        <span class="truncate text-[11px] leading-4 text-muted-foreground">{{ node.name }}</span>
      </template>
    </div>
    <template v-if="isDir && expanded">
      <FileTreeItem
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :selected-path="selectedPath"
        @select="emit('select', $event)"
      />
    </template>
  </div>
</template>
