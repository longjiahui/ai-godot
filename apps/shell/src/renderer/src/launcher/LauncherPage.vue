<script setup lang="ts">
/**
 * manager 页（应用启动首屏）：项目发现/CRUD/启动入口。
 * 注册表 = localStorage 路径列表 + 逐行 project.json 元数据（磁盘事实源，失同步以磁盘为准）。
 * 「移除出列表」即归档（目录与数据不动）；启动三态 = 默认（分体按钮：启动 + 下拉静默启动）/
 * 启动中（loading）/ 已启动（停止语义 + 打开窗口 + 地址行信息块「地址行即状态」）。
 * 运行信息单源 = main app:companion-list（useLauncher infos），广播 app:companion-status 作失效信号。
 * 本窗关闭 = 退出整个程序（含全部配套，R6）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AppWindow,
  Check,
  ChevronDown,
  Copy,
  FolderOpen,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2
} from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { Scroll } from '@/components/anfo'
import { isShellError } from '@/lib/shell'
import {
  infoOf,
  mcpAuthStatusText,
  mcpAuthWarning,
  rowErrorText,
  rowPhase,
  tokenMask,
  useLauncher,
  type LauncherRow
} from '@/composables/useLauncher'
import type { CompanionRuntimeInfo, McpAuthMode } from '../../../shared/ipc'
import type { ProjectDialogResult } from '@/dialogs/EditOrCreateProjectDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const { rows, listError, booting, reload, refreshInfos, addDiscovered, addPathToList, removeFromList, setMcpAuth, launch, stop, openWindow } =
  useLauncher()

const busy = ref(false)
const actionError = ref<string | null>(null)

const hasRows = computed(() => rows.value.length > 0)

function titleOf(row: LauncherRow): string {
  return row.meta?.name ?? row.path
}

/** 地址行状态（方案 A「地址行即状态」）：mcp 行随 gateway（挂在 HTTP 端口下）。 */
type LineState = 'starting' | 'ready' | 'error'
interface InfoLine {
  key: string
  label: string
  value: string
  state: LineState
  copy: string
}

function infoLinesOf(info: CompanionRuntimeInfo): InfoLine[] {
  return [
    { key: 'gateway', label: 'gateway', value: info.addresses.httpUrl, state: info.gateway, copy: info.addresses.httpUrl },
    { key: 'editor', label: 'editor', value: info.addresses.wsUrl, state: info.editor, copy: info.addresses.wsUrl },
    { key: 'mcp', label: 'mcp', value: info.addresses.mcpUrl, state: info.gateway, copy: info.addresses.mcpUrl }
  ]
}

function badgeOf(info: CompanionRuntimeInfo): { label: string; class: string } {
  if (info.gateway === 'error' || info.editor === 'error') return { label: '异常', class: 'bg-destructive/15 text-destructive' }
  if (info.gateway !== 'ready' || info.editor !== 'ready') return { label: '启动中', class: 'bg-muted text-muted-foreground' }
  return { label: '已启动', class: 'bg-primary/15 text-primary' }
}

/* ----------------------------- MCP 鉴权（行内开关：配置值 + 当前运行值） ----------------------------- */

/** 运行中实例的实际鉴权模式（未运行 = null）。 */
function runningMcpAuthOf(row: LauncherRow): McpAuthMode | null {
  return infoOf(row)?.mcpAuth ?? null
}

/** 免鉴权警示小字（配置值口径；null = 鉴权开启，无警示）。 */
function warningOf(row: LauncherRow): string | null {
  return row.meta === null ? null : mcpAuthWarning(row.meta.mcpAuth)
}

/** 切换行内 MCP 鉴权开关：落 project.json；鉴权模式是 spawn 期参数，运行中实例不变（下次启动生效）。 */
async function toggleMcpAuth(row: LauncherRow, authRequired: boolean): Promise<void> {
  if (row.meta === null) return
  actionError.value = null
  try {
    await setMcpAuth(row.path, authRequired ? 'required' : 'optional')
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  }
}

/* ----------------------------- 复制（地址/token 一键复制；1.2s 反馈） ----------------------------- */

const copiedKey = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

async function copyText(key: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    if (copiedTimer !== null) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedKey.value = null
    }, 1200)
  } catch {
    actionError.value = '复制失败：剪贴板不可用'
  }
}

/* ----------------------------- 对话框与动作 ----------------------------- */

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

/** 启动（mode=window 正常启动开窗；mode=silent 静默启动原地拉起配套不开窗）。 */
async function start(row: LauncherRow, mode: 'window' | 'silent'): Promise<void> {
  if (row.meta === null || rowPhase(row) !== 'idle') return
  actionError.value = null
  try {
    await launch(row.path, mode)
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  }
}

/** 停止配套（危险操作确认）：gateway/编辑器/试玩实例全套终止，窗口一并关闭。 */
async function stopRow(row: LauncherRow): Promise<void> {
  if (row.meta === null) return
  actionError.value = null
  const result = await dialogs.ConfirmDialog({
    title: '停止项目配套',
    message: `停止「${titleOf(row)}」的配套？gateway、headless 编辑器与试玩实例将全部终止，workspace 窗口一并关闭。`,
    confirmLabel: '停止',
    danger: true
  })
  if (!(result.type === 'resolve' && 'value' in result && result.value === true)) return
  try {
    await stop(row.path)
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  }
}

/** 打开 workspace 窗（静默会话 = 挂窗升级；已有窗 = 聚焦；未运行 = 等价正常启动）。 */
async function openWindowRow(row: LauncherRow): Promise<void> {
  actionError.value = null
  try {
    await openWindow(row.path)
  } catch (e) {
    actionError.value = isShellError(e) ? `${e.code}: ${e.message}` : String(e)
  }
}

let unsubStatus: (() => void) | null = null

onMounted(() => {
  void reload()
  void refreshInfos()
  // 广播 = 失效信号（main 状态单源变更即重拉清单；workspace 页同通道消费自己的 error 横幅）
  unsubStatus = window.shell.onCompanionStatus(() => {
    void refreshInfos()
  })
})
onBeforeUnmount(() => {
  unsubStatus?.()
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
              <!-- 运行态徽标：三态语义（启动中/已启动/异常），数据 = companion-list 单源 -->
              <Badge
                v-if="infoOf(row) !== null"
                :class="badgeOf(infoOf(row)!).class"
                class="flex-none px-1 text-[10px] leading-4"
                data-testid="launcher-state"
              >
                {{ badgeOf(infoOf(row)!).label }}
              </Badge>
            </div>
            <!-- 免鉴权警示（配置值口径；运行中的实际值见下方状态行与运行信息块） -->
            <p v-if="warningOf(row) !== null" class="mt-px text-[10px] leading-4 text-amber-600">
              {{ warningOf(row) }}
            </p>
            <p
              v-if="row.meta?.description !== null && row.meta?.description !== undefined && row.meta.description !== ''"
              class="mt-px truncate text-[11px] leading-4 text-muted-foreground"
            >
              {{ row.meta.description }}
            </p>
            <p class="path-tail mt-px truncate text-[10px] leading-4 text-muted-foreground/80">{{ row.path }}</p>
            <!-- MCP 鉴权开关：配置值（落 project.json）+ 当前运行中的实际值（不一致 = 下次启动生效） -->
            <div v-if="row.meta !== null" class="mt-1 flex items-center gap-2" data-testid="launcher-mcp-auth">
              <span class="flex-none text-[10px] leading-4 text-muted-foreground">MCP 鉴权</span>
              <Switch
                size="sm"
                :model-value="row.meta.mcpAuth === 'required'"
                :disabled="busy"
                :aria-label="row.meta.mcpAuth === 'required' ? 'MCP 鉴权已开启' : 'MCP 鉴权已关闭'"
                @update:model-value="(v: boolean) => toggleMcpAuth(row, v)"
              />
              <span class="truncate text-[10px] leading-4 text-muted-foreground">
                {{ mcpAuthStatusText(row.meta.mcpAuth, runningMcpAuthOf(row)) }}
              </span>
            </div>
            <p v-if="rowErrorText(row) !== null" class="mt-1 text-[10px] leading-4 text-destructive">
              {{ rowErrorText(row) }}（可「移除出列表」后重新添加）
            </p>

            <!-- 运行信息块（地址行即状态）：行 = 转圈(启动中)/圆点(就绪浮现地址)/红点+红文(异常)；各行尾复制 -->
            <div
              v-if="infoOf(row) !== null"
              class="mt-2 flex flex-col gap-1 rounded-md border border-border/60 bg-background/40 px-2.5 py-2"
              data-testid="launcher-info"
            >
              <div v-for="line in infoLinesOf(infoOf(row)!)" :key="line.key" class="flex items-center gap-1.5">
                <LoaderCircle
                  v-if="line.state === 'starting'"
                  class="size-3 flex-none animate-spin motion-reduce:animate-none text-muted-foreground"
                  aria-hidden="true"
                />
                <span
                  v-else
                  class="size-1.5 flex-none rounded-full"
                  :class="line.state === 'error' ? 'bg-destructive' : 'bg-emerald-500'"
                  aria-hidden="true"
                />
                <span class="flex-none text-[10px] uppercase tracking-wide" :class="line.state === 'error' ? 'text-destructive' : 'text-muted-foreground'">
                  {{ line.label }}
                </span>
                <span class="truncate" :class="line.state === 'error' ? 'text-destructive' : 'text-foreground/90'">{{ line.value }}</span>
                <button
                  type="button"
                  class="flex-none rounded-sm p-0.5 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
                  :aria-label="`复制 ${line.label} 地址`"
                  @click="copyText(`${row.path}:${line.key}`, line.copy)"
                >
                  <Check v-if="copiedKey === `${row.path}:${line.key}`" class="size-3 text-emerald-500" />
                  <Copy v-else class="size-3" />
                </button>
              </div>
              <!-- token 行：掩码展示 + 复制完整值；运行中实例免鉴权时整行替换为状态说明
                   （token 仍生成——工具面/审计/会话面照旧要用，只是此处没有复制入口） -->
              <div v-if="runningMcpAuthOf(row) === 'optional'" class="flex items-center gap-1.5">
                <span class="size-1.5 flex-none rounded-full bg-amber-500" aria-hidden="true" />
                <span class="flex-none text-[10px] uppercase tracking-wide text-muted-foreground">auth</span>
                <span class="truncate text-amber-600">未启用鉴权</span>
              </div>
              <div v-else class="flex items-center gap-1.5">
                <span class="size-1.5 flex-none rounded-full bg-border" aria-hidden="true" />
                <span class="flex-none text-[10px] uppercase tracking-wide text-muted-foreground">token</span>
                <span class="truncate text-foreground/90">{{ tokenMask(infoOf(row)!.token) ?? '生成中…' }}</span>
                <button
                  v-if="infoOf(row)!.token !== null && infoOf(row)!.token !== ''"
                  type="button"
                  class="flex-none rounded-sm p-0.5 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
                  aria-label="复制完整 token"
                  @click="copyText(`${row.path}:token`, infoOf(row)!.token!)"
                >
                  <Check v-if="copiedKey === `${row.path}:token`" class="size-3 text-emerald-500" />
                  <Copy v-else class="size-3" />
                </button>
              </div>
              <!-- 组件级 error：行内 Alert 显结构化 detail（悬停看全文） -->
              <Alert
                v-if="infoOf(row)!.detail !== null"
                variant="destructive"
                class="mt-1 rounded-md px-2 py-1 text-[10px] leading-4"
              >
                <span class="line-clamp-2" :title="infoOf(row)!.detail ?? ''">{{ infoOf(row)!.detail }}</span>
              </Alert>
            </div>
          </div>

          <div class="flex flex-none items-center gap-1.5">
            <!-- 已启动：停止语义（危险确认）+ 打开窗口（仅静默无窗时） -->
            <template v-if="rowPhase(row) === 'running'">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    data-testid="launcher-stop"
                    variant="outline"
                    class="h-7 gap-1 border-destructive/40 px-3 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                    :disabled="busy"
                    @click="stopRow(row)"
                  >
                    <Square class="size-3" />
                    停止
                  </Button>
                </TooltipTrigger>
                <TooltipContent>停止配套（gateway/编辑器/试玩实例；窗口一并关闭）</TooltipContent>
              </Tooltip>
              <!-- 打开窗口常驻面：窗关（任意起源）或静默起源（关窗仅脱钩，窗口开着时点击 = 聚焦） -->
              <Tooltip v-if="infoOf(row) !== null && (infoOf(row)!.windowOpen === false || infoOf(row)!.detachOnClose)">
                <TooltipTrigger as-child>
                  <Button
                    data-testid="launcher-open-window"
                    variant="ghost"
                    class="size-7 rounded-md text-muted-foreground [&_svg]:size-3"
                    aria-label="打开 workspace 窗口"
                    :disabled="busy"
                    @click="openWindowRow(row)"
                  >
                    <AppWindow />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ infoOf(row)!.windowOpen ? '聚焦 workspace 窗口' : '打开 workspace 窗口（配套运行中，挂窗不重启）' }}</TooltipContent>
              </Tooltip>
            </template>

            <!-- 启动中：loading 单按钮 -->
            <Button
              v-else-if="rowPhase(row) === 'launching'"
              data-testid="launcher-launch"
              size="sm"
              class="h-7 gap-1 px-3 text-[11px]"
              disabled
            >
              <LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />
              启动中…
            </Button>

            <!-- 默认：分体按钮 [启动 ▾]，下拉 = 静默启动；meta 未登记时整体禁用（保持既有可现行态） -->
            <Tooltip v-else>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <Button
                    data-testid="launcher-launch"
                    size="sm"
                    class="h-7 gap-1 rounded-r-none px-3 text-[11px]"
                    :disabled="busy || row.meta === null"
                    @click="start(row, 'window')"
                  >
                    <Play class="size-3" />
                    启动
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child :disabled="busy || row.meta === null">
                      <Button
                        data-testid="launcher-launch-more"
                        size="sm"
                        class="h-7 w-5 rounded-l-none border-l border-primary-foreground/25 px-0"
                        aria-label="更多启动方式"
                      >
                        <ChevronDown class="size-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" class="min-w-44">
                      <DropdownMenuItem
                        data-testid="launcher-launch-silent"
                        class="gap-1.5 text-[11px]"
                        @click="start(row, 'silent')"
                      >
                        <LoaderCircle v-if="row.launching" class="size-3 animate-spin motion-reduce:animate-none" />
                        <Play v-else class="size-3" />
                        静默启动
                        <span class="ml-auto text-[10px] text-muted-foreground">不开窗，原地拉起配套</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              </TooltipTrigger>
              <TooltipContent>启动项目配套并打开 workspace 窗口；下拉可选静默启动</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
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
                </span>
              </TooltipTrigger>
              <TooltipContent>编辑 {{ row.meta?.name }}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-flex">
                  <Button
                    variant="ghost"
                    class="size-7 rounded-md text-muted-foreground [&_svg]:size-3"
                    :aria-label="`移除 ${titleOf(row)}`"
                    :disabled="busy || infoOf(row) !== null"
                    @click="openRemove(row)"
                  >
                    <Trash2 />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{{ infoOf(row) !== null ? '配套运行中，停止后再移除' : '移除出列表（不删除目录与数据）' }}</TooltipContent>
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
