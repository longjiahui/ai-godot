<script setup lang="ts">
/**
 * manager 页（应用启动首屏）：项目发现/CRUD/启动入口。
 * 注册表 = localStorage 路径列表 + 逐行 project.json 元数据（磁盘事实源，失同步以磁盘为准）。
 * 「移除出列表」即归档（目录与数据不动）；启动 = app:launch-project（开 workspace 窗 + 起配套，
 * 同项目重复启动 = 聚焦已有窗）；本窗关闭 = 退出整个程序。
 */
import { computed, onMounted, ref } from 'vue'
import { FolderOpen, LoaderCircle, Pencil, Play, Plus, Trash2 } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { isShellError } from '@/lib/shell'
import { rowErrorText, useLauncher, type LauncherRow } from '@/composables/useLauncher'
import type { ProjectDialogResult } from '@/dialogs/EditOrCreateProjectDialog.vue'

const { rows, listError, booting, reload, refreshRunning, addDiscovered, removeFromList, updateMeta, launch } = useLauncher()

const busy = ref(false)
const actionError = ref<string | null>(null)

const hasRows = computed(() => rows.value.length > 0)

function titleOf(row: LauncherRow): string {
  return row.meta?.name ?? row.path
}

async function openCreate(): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({})
  if (!(result.type === 'resolve' && 'value' in result) || result.value === null) return
  const value = result.value
  if (value.op !== 'create') return
  busy.value = true
  actionError.value = null
  try {
    await window.shell.projectCreate(value.payload)
    await reload()
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  } finally {
    busy.value = false
  }
}

async function openEdit(row: LauncherRow): Promise<void> {
  if (row.meta === null) return
  const result = await dialogs.EditOrCreateProjectDialog({
    project: { name: row.meta.name, description: row.meta.description, path: row.meta.path }
  })
  if (!(result.type === 'resolve' && 'value' in result) || result.value === null) return
  const value = result.value
  if (value.op !== 'edit') return
  busy.value = true
  actionError.value = null
  try {
    await updateMeta(value.path, { name: value.name, description: value.description })
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  } finally {
    busy.value = false
  }
}

async function openRemove(row: LauncherRow): Promise<void> {
  const title = row.meta?.name ?? row.path
  const result = await dialogs.ConfirmDialog({
    title: '移除出列表',
    message: `将「${title}」从项目列表移除？项目目录与 .anfogame 数据不受影响，重新添加即可找回。`,
    confirmLabel: '移除',
    danger: true
  })
  if (!(result.type === 'resolve' && 'value' in result && result.value === true)) return
  removeFromList(row.path)
}

/** 添加项目：选目录 → 登记预检 → 缺插件需确认注入（零侵入为默认）→ 写 project.json + 入列。 */
async function openAdd(): Promise<void> {
  const pick = await window.shell.dialogPickDirectory('选择要添加的 Godot 项目目录（含 project.godot）')
  if (pick.c !== 0) {
    actionError.value = `${pick.c}: ${pick.message}`
    return
  }
  const dir = pick.data
  if (dir === null) return
  busy.value = true
  actionError.value = null
  try {
    const pre = await window.shell.projectPrecheck(dir)
    if (pre.c !== 0) throw new Error(`${pre.c}: ${pre.message}`)
    if (!pre.data.valid) {
      actionError.value = '目标目录缺 project.godot（登记要求是 Godot 项目根目录）'
      return
    }
    let injectPlugin = false
    if (!pre.data.hasPlugin || !pre.data.hasPortPatch) {
      const missing = pre.data.hasPlugin ? '插件缺端口补丁' : '未检测到 godot-ai 插件'
      const confirm = await dialogs.ConfirmDialog({
        title: '安装 godot-ai 配套',
        message: `该目录${missing}。安装配套 = ${pre.data.hasPlugin ? '补写端口补丁（一个文件）' : '复制插件 + 补写端口补丁'}${
          pre.data.hasPlugin ? '' : '，并执行一次 headless import'
        }；不安装则 editor_* 工具不可用（试玩/测试不受影响，也不支持多项目并行）。是否安装？`,
        confirmLabel: '安装配套'
      })
      injectPlugin = confirm.type === 'resolve' && 'value' in confirm && confirm.value === true
    }
    const meta = await addDiscovered(dir, injectPlugin)
    void meta
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  } finally {
    busy.value = false
  }
}

async function start(row: LauncherRow): Promise<void> {
  if (row.meta === null || row.launching || row.running) return
  actionError.value = null
  try {
    await launch(row.path)
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  }
}

onMounted(() => {
  void reload()
  void refreshRunning()
})
</script>

<template>
  <div class="flex h-full flex-col bg-background text-foreground">
    <!-- 头部：品牌 + 新建 -->
    <div class="flex flex-none items-center justify-between border-b border-border px-6 py-4">
      <div>
        <h1 class="text-sm font-semibold tracking-wider text-foreground">anfogame · 项目</h1>
        <p class="mt-0.5 text-[11px] text-muted-foreground">选择一个项目启动；配套（gateway / 编辑器 / godot-ai / MCP）随项目启动</p>
      </div>
      <button
        data-testid="launcher-create"
        class="inline-flex h-7 items-center gap-1 rounded-sm bg-primary px-3 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
        :disabled="busy"
        @click="openCreate"
      >
        <Plus class="size-3.5" />
        新建项目
      </button>
    </div>

    <!-- 列表 -->
    <div class="min-h-0 flex-1 overflow-y-auto px-6 py-4">
      <p
        v-if="actionError !== null || listError !== null"
        class="mb-3 rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive"
      >
        {{ actionError ?? (listError !== null ? `${listError.code}：${listError.message}` : '') }}
      </p>

      <div v-if="booting" class="flex items-center gap-2 py-10 text-xs text-muted-foreground">
        <LoaderCircle class="size-4 animate-spin motion-reduce:animate-none" />
        加载项目…
      </div>

      <div v-else-if="!hasRows" class="flex flex-col items-center gap-3 py-16">
        <FolderOpen class="size-6 text-muted-foreground/50" aria-hidden="true" />
        <p class="text-xs text-muted-foreground">
          还没有项目。新建一个，或
          <button class="text-foreground underline underline-offset-2" :disabled="busy" @click="openAdd">添加已有项目目录</button>。
        </p>
      </div>

      <ul v-else class="flex flex-col gap-2">
        <li
          v-for="row in rows"
          :key="row.path"
          data-testid="launcher-row"
          class="group relative flex items-start gap-3 rounded-sm border border-border bg-card/40 px-4 py-3 transition-colors hover:bg-accent/30"
        >
          <FolderOpen class="mt-0.5 size-4 flex-none text-muted-foreground" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-2">
              <span class="truncate text-[13px] font-semibold leading-5">{{ row.meta?.name ?? row.path }}</span>
              <span
                v-if="row.running"
                class="flex-none rounded-sm bg-primary/15 px-1 text-[10px] leading-4 text-primary"
              >
                运行中
              </span>
            </div>
            <p
              v-if="row.meta?.description !== null && row.meta?.description !== undefined && row.meta.description !== ''"
              class="mt-px truncate text-[11px] leading-4 text-muted-foreground"
            >
              {{ row.meta.description }}
            </p>
            <p class="path-tail mt-px truncate text-[10px] leading-4 text-muted-foreground/80">{{ row.path }}</p>
            <p v-if="rowErrorText(row) !== null" class="mt-1 text-[10px] leading-4 text-destructive">
              {{ rowErrorText(row) }}（可「移除出列表」后重新添加）
            </p>
          </div>
          <div class="flex flex-none items-center gap-1.5">
            <button
              data-testid="launcher-launch"
              class="inline-flex h-7 items-center gap-1 rounded-sm bg-primary px-3 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="busy || row.meta === null || row.launching || row.running"
              :title="row.running ? '已在运行（聚焦其窗口）' : '启动项目配套并打开'"
              @click="start(row)"
            >
              <LoaderCircle v-if="row.launching" class="size-3 animate-spin motion-reduce:animate-none" />
              <Play v-else class="size-3" />
              {{ row.running ? '运行中' : row.launching ? '启动中…' : '启动' }}
            </button>
            <button
              v-if="row.meta !== null"
              class="icon-btn"
              :aria-label="`编辑 ${row.meta.name}`"
              :title="`编辑 ${row.meta.name}`"
              :disabled="busy"
              @click="openEdit(row)"
            >
              <Pencil class="size-3" />
            </button>
            <button
              class="icon-btn"
              :aria-label="`移除 ${titleOf(row)}`"
              :title="`移除出列表（不删除目录与数据）`"
              :disabled="busy"
              @click="openRemove(row)"
            >
              <Trash2 class="size-3" />
            </button>
          </div>
        </li>
      </ul>

      <div v-if="hasRows" class="mt-4">
        <button
          class="inline-flex h-7 items-center gap-1 rounded-sm border border-border px-3 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-40"
          :disabled="busy"
          @click="openAdd"
        >
          <FolderOpen class="size-3.5" />
          添加已有项目目录
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Tailwind v4：SFC 内联样式表是隔离编译单元，@apply 需 @reference 主入口才能解析工具类 */
@reference '../assets/main.css';

.icon-btn {
  @apply inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground;
}
</style>
