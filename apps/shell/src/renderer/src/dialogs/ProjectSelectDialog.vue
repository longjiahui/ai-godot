<script setup lang="ts">
// 项目选择与管理对话框：活跃项目列表 + 三模式新建 + 编辑 + 归档 + 点击行切换全局选中。
// typed resolve：行点击切换成功 resolve(项目 id)；Esc / 点空白处 = reject('dismiss')。
// 自包含类型约定（同 EditOrCreateProjectDialog）：props/expose 泛型不用跨模块导入类型。
import { computed, onBeforeUnmount, onMounted, ref, toRefs } from 'vue'
import { Archive, FolderOpen, LoaderCircle, Pencil, Plus } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'

const props = defineProps<{
  /** 当前全局选中项目 id（列表高亮锚点；可省略） */
  selectedId?: string
}>()

const { resolve, reject } = useDialogContext<string>()

type ProjectRow = { id: string; name: string; description: string | null; path: string; archivedAt: string | null }
type RowError = { id: string; message: string }

const projects = ref<ProjectRow[]>([])
const loading = ref(true)
const busy = ref(false)
const listError = ref<string | null>(null)
const rowErrors = ref<RowError[]>([])
const { selectedId: selectedIdRef } = toRefs(props)
const currentSelectedId = computed(() => selectedIdRef.value ?? null)

function rowErrorOf(id: string): string | null {
  return rowErrors.value.find((e) => e.id === id)?.message ?? null
}

async function reload(): Promise<void> {
  loading.value = true
  listError.value = null
  try {
    const env = await window.shell.projectList()
    if (env.c !== 0) throw new Error(`${env.c}: ${env.message}`)
    projects.value = env.data
  } catch (e) {
    listError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

/** 点击行 = 切换全局选中并关闭（gateway 校验项目存在且未归档；运行中由 useProjects 前置阻断）。 */
async function pick(project: ProjectRow): Promise<void> {
  if (busy.value) return
  busy.value = true
  rowErrors.value = []
  try {
    const env = await window.shell.projectSelect(project.id)
    if (env.c !== 0) throw new Error(`${env.c}: ${env.message}`)
    resolve(project.id)
  } catch (e) {
    rowErrors.value = [{ id: project.id, message: e instanceof Error ? e.message : String(e) }]
  } finally {
    busy.value = false
  }
}

async function openCreate(): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({})
  if (result.type === 'resolve' && 'value' in result && result.value !== null) await reload()
}

async function openEdit(project: ProjectRow): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({ project })
  if (result.type === 'resolve' && 'value' in result && result.value !== null) await reload()
}

async function openArchive(project: ProjectRow): Promise<void> {
  const result = await dialogs.ConfirmDialog({
    title: '归档项目',
    message: `将「${project.name}」标记为已归档？项目文件不受影响，仅从活跃列表隐藏；其会话保留（归档管理后续提供）。`,
    confirmLabel: '归档',
    danger: true
  })
  if (!(result.type === 'resolve' && 'value' in result && result.value === true)) return
  rowErrors.value = []
  try {
    const env = await window.shell.projectArchive(project.id)
    if (env.c !== 0) throw new Error(`${env.c}: ${env.message}`)
    await reload()
  } catch (e) {
    rowErrors.value = [{ id: project.id, message: e instanceof Error ? e.message : String(e) }]
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') reject('dismiss')
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  void reload()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

defineExpose<DialogExposed<string>>(createDialogExpose<string>())
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    @click.self="reject('dismiss')"
  >
    <div class="flex max-h-[70vh] w-full max-w-md flex-col rounded-md border border-border bg-card shadow-2xl">
      <div class="flex flex-none items-center justify-between border-b border-border px-4 py-3">
        <h2 class="text-sm font-semibold tracking-wider text-card-foreground">选择项目</h2>
        <button
          class="inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          :disabled="busy"
          @click="openCreate"
        >
          <Plus class="size-3.5" />
          新建项目
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <p v-if="listError !== null" class="px-2 py-3 text-[11px] leading-relaxed text-destructive">
          {{ listError }}
        </p>
        <div v-else-if="loading" class="flex items-center justify-center gap-2 px-2 py-8 text-[11px] text-muted-foreground">
          <LoaderCircle class="size-3.5 animate-spin motion-reduce:animate-none" />
          加载中…
        </div>
        <p v-else-if="projects.length === 0" class="px-2 py-8 text-center text-[11px] text-muted-foreground">
          还没有项目，点击右上角「新建项目」开始。
        </p>
        <ul v-else class="flex flex-col gap-0.5">
          <li v-for="project in projects" :key="project.id">
            <div
              data-testid="project-option"
              class="group relative flex cursor-pointer items-start gap-2 rounded-sm px-2 py-2 transition-colors"
              :class="project.id === currentSelectedId ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'"
              role="button"
              tabindex="0"
              @click="pick(project)"
              @keydown.enter="pick(project)"
            >
              <FolderOpen class="mt-0.5 size-3.5 flex-none text-muted-foreground" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <div class="flex items-baseline gap-1.5">
                  <span class="truncate text-[13px] font-semibold leading-5">{{ project.name }}</span>
                  <span
                    v-if="project.id === currentSelectedId"
                    class="flex-none rounded-sm bg-primary/15 px-1 text-[10px] leading-4 text-primary"
                  >
                    当前
                  </span>
                </div>
                <p
                  v-if="project.description !== null && project.description !== ''"
                  class="mt-px truncate text-[11px] leading-4 text-muted-foreground"
                >
                  {{ project.description }}
                </p>
                <p class="path-tail mt-px truncate text-[10px] leading-4 text-muted-foreground/80">
                  {{ project.path }}
                </p>
                <p v-if="rowErrorOf(project.id) !== null" class="mt-1 text-[10px] leading-4 text-destructive">
                  {{ rowErrorOf(project.id) }}
                </p>
              </div>
              <div
                class="absolute right-1.5 top-1.5 flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
              >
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
                  :aria-label="`归档 ${project.name}`"
                  :title="`归档 ${project.name}`"
                  @click.stop="openArchive(project)"
                >
                  <Archive class="size-3" />
                </button>
              </div>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Tailwind v4：SFC 内联样式表是隔离编译单元，@apply 需 @reference 主入口才能解析工具类 */
@reference '../assets/main.css';

.icon-btn {
  @apply inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground;
}
</style>
