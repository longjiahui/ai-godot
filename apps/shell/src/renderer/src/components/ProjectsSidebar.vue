<script setup lang="ts">
// 项目侧栏：两级树。项目行 = 折叠/展开（不可选中，带 mock 会话计数 + hover 编辑/删除）；
// 会话行 = 可选中（选中态由 useProjects.selectedSessionId 单源）。
import { ref } from 'vue'
import {
  Archive,
  ChevronRight,
  LoaderCircle,
  MessageSquarePlus,
  Moon,
  Pencil,
  Plus,
  Sun,
  Trash2
} from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { useProjects, type Project, type Session } from '@/composables/useProjects'

const {
  projects,
  selectedSessionId,
  selectSession,
  sessionsOf,
  createDraftSession,
  create,
  update,
  remove,
  archive
} = useProjects()

/** 折叠集合（默认全部展开；不可变替换触发响应式）。 */
const collapsedIds = ref<Set<string>>(new Set())

function isExpanded(id: string): boolean {
  return !collapsedIds.value.has(id)
}

function toggleCollapse(id: string): void {
  const next = new Set(collapsedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsedIds.value = next
}

async function openCreate(): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({})
  if (result.type === 'resolve' && 'value' in result && result.value) create(result.value)
}

async function openEdit(project: Project): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({ project })
  if (result.type === 'resolve' && 'value' in result && result.value) update(project.id, result.value)
}

async function openRemove(project: Project): Promise<void> {
  const result = await dialogs.ConfirmDialog({
    title: '删除项目',
    message: `将「${project.name}」从列表移除？其会话列表一并移除，原型阶段不触碰文件系统。`,
    confirmLabel: '删除',
    danger: true
  })
  if (result.type === 'resolve' && 'value' in result && result.value) remove(project.id)
}

function openArchive(session: Session): void {
  // 原型：归档即时生效（真实实现 = 置 archivedAt，运行中先收敛）
  archive(session.id)
}

function openNewSession(project: Project): void {
  // 新建占位会话并选中；保证所在项目处于展开态
  collapsedIds.value.delete(project.id)
  createDraftSession(project.id)
}

const isDark = ref(document.documentElement.classList.contains('dark'))

function toggleTheme(): void {
  isDark.value = !isDark.value
  document.documentElement.classList.toggle('dark', isDark.value)
}
</script>

<template>
  <aside class="flex min-h-0 flex-col bg-card/40">
    <div class="flex flex-none items-center justify-between p-3">
      <span class="text-[11px] font-medium text-muted-foreground">项目 · {{ projects.length }}</span>
      <button
        class="inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        @click="openCreate"
      >
        <Plus class="size-3.5" />
        新建
      </button>
    </div>

    <ul v-if="projects.length > 0" class="min-h-0 flex-1 overflow-y-auto py-1">
      <li v-for="project in projects" :key="project.id">
        <!-- 项目行：点击 = 折叠/展开（不可选中） -->
        <div
          class="group relative flex cursor-pointer items-start gap-2 px-3 py-2 transition-colors hover:bg-accent/50"
          role="button"
          tabindex="0"
          @click="toggleCollapse(project.id)"
          @keydown.enter="toggleCollapse(project.id)"
        >
          <ChevronRight
            class="mt-0.5 size-3 flex-none text-muted-foreground transition-transform"
            :class="isExpanded(project.id) ? 'rotate-90' : ''"
            aria-hidden="true"
          />
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-1.5">
              <span class="truncate text-[13px] font-semibold leading-5">{{ project.name }}</span>
              <span class="text-[10px] leading-5 text-muted-foreground/70">
                {{ sessionsOf(project.id).length }}
              </span>
            </div>
            <p
              v-if="project.description"
              class="mt-px truncate text-[11px] leading-4 text-muted-foreground"
            >
              {{ project.description }}
            </p>
            <p class="path-tail mt-px text-[10px] leading-4 text-muted-foreground/80">
              {{ project.path }}
            </p>
          </div>

          <div
            class="absolute right-1.5 top-1.5 flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <button
              class="icon-btn"
              :aria-label="`新建会话 ${project.name}`"
              :title="`新建会话 ${project.name}`"
              @click.stop="openNewSession(project)"
            >
              <MessageSquarePlus class="size-3" />
            </button>
            <button
              class="icon-btn"
              :aria-label="`编辑 ${project.name}`"
              :title="`编辑 ${project.name}`"
              @click.stop="openEdit(project)"
            >
              <Pencil class="size-3" />
            </button>
            <button
              class="icon-btn"
              :aria-label="`删除 ${project.name}`"
              :title="`删除 ${project.name}`"
              @click.stop="openRemove(project)"
            >
              <Trash2 class="size-3" />
            </button>
          </div>
        </div>

        <!-- 会话列表：可选中；左位 = 运行状态指示，右位 = hover 归档 -->
        <ul v-if="isExpanded(project.id)" class="pb-1">
          <li v-for="session in sessionsOf(project.id)" :key="session.id">
            <div
              class="group/row relative flex w-full cursor-pointer items-center gap-2 py-1.5 pl-8 pr-3 text-left transition-colors"
              :class="
                session.id === selectedSessionId
                  ? 'bg-accent text-accent-foreground'
                  : 'hover:bg-accent/50'
              "
              role="button"
              tabindex="0"
              :aria-current="session.id === selectedSessionId ? 'true' : undefined"
              @click="selectSession(session.id)"
              @keydown.enter="selectSession(session.id)"
            >
              <span
                v-if="session.id === selectedSessionId"
                class="absolute inset-y-0.5 left-0 w-0.5 bg-primary"
                aria-hidden="true"
              />

              <!-- 运行状态指示：运行中 = 旋转 loader；空闲 = 空心占位圈 -->
              <span class="flex size-3 flex-none items-center justify-center" aria-hidden="true">
                <LoaderCircle
                  v-if="session.running"
                  class="size-3 animate-spin text-primary motion-reduce:animate-none"
                />
                <span v-else class="size-1.5 rounded-full border border-current opacity-40" />
              </span>

              <span
                class="truncate text-[11px] leading-4"
                :class="session.draft ? 'italic text-muted-foreground' : ''"
              >
                {{ session.title }}
              </span>

              <div
                class="absolute right-1.5 flex gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100"
              >
                <button
                  class="icon-btn"
                  :aria-label="`归档 ${session.title}`"
                  :title="`归档 ${session.title}`"
                  @click.stop="openArchive(session)"
                >
                  <Archive class="size-3" />
                </button>
              </div>
            </div>
          </li>
          <li v-if="sessionsOf(project.id).length === 0">
            <p class="py-1 pl-8 text-[10px] leading-4 text-muted-foreground/60">暂无会话</p>
          </li>
        </ul>
      </li>
    </ul>

    <div v-else class="flex-1 px-3 py-8 text-[11px] leading-relaxed text-muted-foreground">
      还没有项目。
      <button class="text-foreground underline underline-offset-2" @click="openCreate">
        新建一个
      </button>
      开始。
    </div>

    <!-- 侧栏底部：主题切换居右（padding 自撑，不定义固定高） -->
    <div class="flex flex-none items-center justify-end p-3">
      <button
        class="inline-flex h-6 items-center gap-1.5 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        @click="toggleTheme"
      >
        <Sun v-if="isDark" class="size-3.5" />
        <Moon v-else class="size-3.5" />
        {{ isDark ? '暗色' : '亮色' }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
/* Tailwind v4：SFC 内联样式表是隔离编译单元，@apply 需 @reference 主入口才能解析工具类 */
@reference '../assets/main.css';

.icon-btn {
  @apply inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground;
}
</style>
