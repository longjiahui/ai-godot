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
import { Scroll } from '@/components/anfo'
import { isShellError } from '@/lib/shell'
import { rowErrorText, useLauncher, type LauncherRow } from '@/composables/useLauncher'
import type { ProjectDialogResult } from '@/dialogs/EditOrCreateProjectDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const { rows, listError, booting, reload, refreshRunning, addDiscovered, addPathToList, removeFromList, launch } = useLauncher()

const busy = ref(false)
const actionError = ref<string | null>(null)

const hasRows = computed(() => rows.value.length > 0)

function titleOf(row: LauncherRow): string {
  return row.meta?.name ?? row.path
}

async function openCreate(): Promise<void> {
  const result = await dialogs.EditOrCreateProjectDialog({})
  // 创建/登记已在对话框内完成（pending 态保持打开）；此处只把新项目路径入列并刷新
  if (!(result.type === 'resolve' && 'value' in result) || result.value === null) return
  if (result.value.op === 'create') {
    addPathToList(result.value.project.path)
    await reload()
  }
}

async function openEdit(row: LauncherRow): Promise<void> {
  if (row.meta === null) return
  const result = await dialogs.EditOrCreateProjectDialog({
    project: { name: row.meta.name, description: row.meta.description, path: row.meta.path }
  })
  // 编辑已在对话框内完成（成功才 resolve）
  if (result.type === 'resolve' && 'value' in result && result.value !== null) await reload()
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
        <h1 class="text-sm font-semibold tracking-wider text-foreground">AnfoGame</h1>
      </div>
      <Button
        data-testid="launcher-create"
        size="sm"
        class="h-7 gap-1 px-3 text-[11px]"
        :disabled="busy"
        @click="openCreate"
      >
        <Plus class="size-3.5" />
        新建项目
      </Button>
    </div>

    <!-- 列表 -->
    <Scroll class="min-h-0 flex-1" viewport-class="px-6 py-4">
      <Alert
        v-if="actionError !== null || listError !== null"
        variant="destructive"
        class="mb-3 rounded-md px-2 py-1 text-[11px] leading-4"
      >
        {{ actionError ?? (listError !== null ? `${listError.code}：${listError.message}` : '') }}
      </Alert>

      <!-- 装载骨架：与项目行卡片同构（图标位 + 双行文本） -->
      <div v-if="booting" class="flex flex-col gap-2" aria-busy="true">
        <div v-for="i in 3" :key="i" class="flex items-start gap-3 rounded-md border border-border bg-card/40 px-4 py-3">
          <Skeleton class="size-4 shrink-0 rounded-md" />
          <div class="flex min-w-0 flex-1 flex-col gap-1.5 py-0.5">
            <Skeleton class="h-4 w-1/3" />
            <Skeleton class="h-3 w-1/2" />
          </div>
        </div>
      </div>

      <div v-else-if="!hasRows" class="flex flex-col items-center gap-3 py-16">
        <FolderOpen class="size-6 text-muted-foreground/50" aria-hidden="true" />
        <p class="text-xs text-muted-foreground">
          还没有项目。新建一个，或
          <Button variant="link" class="h-auto p-0 text-xs text-foreground underline underline-offset-2" :disabled="busy" @click="openAdd">添加已有项目目录</Button>。
        </p>
      </div>

      <ul v-else class="flex flex-col gap-2">
        <li
          v-for="row in rows"
          :key="row.path"
          data-testid="launcher-row"
          class="group relative flex items-start gap-3 rounded-md border border-border bg-card/40 px-4 py-3 transition-colors hover:bg-accent/30"
        >
          <FolderOpen class="mt-0.5 size-4 flex-none text-muted-foreground" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-2">
              <span class="truncate text-[13px] font-semibold leading-5">{{ row.meta?.name ?? row.path }}</span>
              <Badge v-if="row.running" class="flex-none bg-primary/15 px-1 text-[10px] leading-4 text-primary">
                运行中
              </Badge>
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
            <!-- 触发器包 span：按钮 disabled（pointer-events-none）时悬停提示仍可显示 -->
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <Button
                    data-testid="launcher-launch"
                    size="sm"
                    class="h-7 gap-1 px-3 text-[11px]"
                    :disabled="busy || row.meta === null || row.launching || row.running"
                    @click="start(row)"
                  >
                    <LoaderCircle v-if="row.launching" class="size-3 animate-spin motion-reduce:animate-none" />
                    <Play v-else class="size-3" />
                    {{ row.running ? '运行中' : row.launching ? '启动中…' : '启动' }}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{{ row.running ? '已在运行（聚焦其窗口）' : '启动项目配套并打开' }}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  v-if="row.meta !== null"
                  variant="ghost"
                  class="size-7 rounded-md text-muted-foreground [&_svg]:size-3"
                  :aria-label="`编辑 ${row.meta.name}`"
                  :disabled="busy"
                  @click="openEdit(row)"
                >
                  <Pencil />
                </Button>
              </TooltipTrigger>
              <TooltipContent>编辑 {{ row.meta?.name }}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  class="size-7 rounded-md text-muted-foreground [&_svg]:size-3"
                  :aria-label="`移除 ${titleOf(row)}`"
                  :disabled="busy"
                  @click="openRemove(row)"
                >
                  <Trash2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>移除出列表（不删除目录与数据）</TooltipContent>
            </Tooltip>
          </div>
        </li>
      </ul>

      <div v-if="hasRows" class="mt-4">
        <Button
          variant="outline"
          size="sm"
          class="h-7 gap-1 px-3 text-[11px] text-muted-foreground"
          :disabled="busy"
          @click="openAdd"
        >
          <FolderOpen class="size-3.5" />
          添加已有项目目录
        </Button>
      </div>
    </Scroll>
  </div>
</template>
