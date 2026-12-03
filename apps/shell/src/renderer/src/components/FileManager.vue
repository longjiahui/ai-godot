<script setup lang="ts">
/**
 * 文件管理器（workspace 右列，宽度由外层 ResizablePanel 控制）：左真实文件树（fs:tree +
 * fs watch 实时刷新 + 手动刷新兜底）；右预览区 = 文本（fs:read 受控读取，超限截断标记）/
 * 图片（dataUrl）/ 场景卡（.tscn/.scn → Play 直跑该场景并收编 + 文本内容）/ 类型占位。
 * 头部 Play/Stop toggle = 整项目实机运行（embed 无载荷，承接原 GamePreview 入口）。
 * 树列与预览列间为可拖拽分栏（reka Splitter，比例持久化）；播放态整宽让给收编 stage。
 * 场景预览与整项目运行共用同一 phase 状态机与 embed 槽——机制上天然互斥
 * （embed 幂等重入先停旧实例；godot-exit 广播把被顶掉入口的相位拉回 idle）。
 * phase 机语言与 GamePreview 一致：floating 降级展示原因；卸载自动 release 防孤儿窗口。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Play, RefreshCw, Square, TriangleAlert } from 'lucide-vue-next'
import { useStageFollow } from '@/stage/useStageFollow'
import { ShellError } from '@/lib/shell'
import { countFiles, loadProjectTree, readProjectFile, type FileNode } from '@/composables/useFileManager'
import { Scroll } from '@/components/anfo'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import FileTreeItem from '@/components/file-manager/FileTreeItem.vue'
import type { EmbedResult, Envelope, ShellEvent } from '../../../shared/ipc'

type Phase = 'idle' | 'launching' | 'embedded' | 'floating' | 'error'

/* ----------------------------- 文件树数据面 ----------------------------- */

const tree = ref<FileNode[]>([])
const loadError = ref<string | null>(null)
const treeLoading = ref(false)

async function reloadTree(): Promise<void> {
  treeLoading.value = true
  try {
    tree.value = await loadProjectTree()
    loadError.value = null
  } catch (e) {
    loadError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    treeLoading.value = false
  }
}
void reloadTree()

const fileCount = computed(() => countFiles(tree.value))

const selectedFile = ref<FileNode | null>(null)
function onSelect(node: FileNode): void {
  selectedFile.value = node
}

const isScene = (node: FileNode): boolean => node.type === 'file' && /\.(tscn|scn)$/i.test(node.path)
const selectedScene = computed<FileNode | null>(() =>
  selectedFile.value !== null && isScene(selectedFile.value) ? selectedFile.value : null
)

/* ----------------------------- 预览数据面（fs:read） ----------------------------- */

/** 预览状态机：idle（无选中）/ loading / text / image / unsupported（类型白名单外）/ error。 */
type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; path: string }
  | { status: 'text'; content: string; truncated: boolean; size: number }
  | { status: 'image'; dataUrl: string; size: number }
  | { status: 'unsupported' }
  | { status: 'error'; message: string }

const preview = ref<PreviewState>({ status: 'idle' })

/** 字节数展示（B/KB/MB 一位小数）。 */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function reloadPreview(): Promise<void> {
  const node = selectedFile.value
  if (node === null || node.type !== 'file') {
    preview.value = { status: 'idle' }
    return
  }
  const path = node.path
  preview.value = { status: 'loading', path }
  try {
    const res = await readProjectFile(path)
    // 竞态守卫：读取期间选中已切换 → 本次结果过期，直接丢弃（无外部副作用可回收）
    if (selectedFile.value?.path !== path) return
    preview.value =
      res.kind === 'text'
        ? { status: 'text', content: res.content, truncated: res.truncated, size: res.size }
        : { status: 'image', dataUrl: res.dataUrl, size: res.size }
  } catch (e) {
    if (selectedFile.value?.path !== path) return
    // 类型白名单外（含「文本白名单但内容为二进制」）→ 占位态，非错误
    if (e instanceof ShellError && e.code === 'E_FS_UNSUPPORTED') {
      preview.value = { status: 'unsupported' }
      return
    }
    preview.value = { status: 'error', message: e instanceof ShellError ? `${e.code}: ${e.message}` : String(e) }
  }
}

// 选中文件变化 → 重载预览（目录选中不存在：树点击目录只做折叠）
watch(
  () => selectedFile.value?.path ?? null,
  () => {
    void reloadPreview()
  }
)

/* ----------------------------- 收编状态机（双入口共用） ----------------------------- */

const phase = ref<Phase>('idle')
const floatingReason = ref<string | null>(null)
const errorMsg = ref<string | null>(null)
/** 本组件最近一次收编实例的 pid（embed 结果回填）：godot-exit 只复位自己启动的实例。 */
const startedPid = ref<number | null>(null)

const el = ref<Element | null>(null)
useStageFollow(el, (report) => window.shell.setStageRect(report))

const showStage = computed(() => phase.value === 'launching' || phase.value === 'embedded' || phase.value === 'floating')

const unsubShell = window.shell.onShellEvent((ev: ShellEvent) => {
  if (ev.type === 'godot-exit') {
    // godot-exit 是按窗广播：只复位「本组件启动的实例」（pid 回填自 embed 结果）。
    // launching 期自身 pid 尚未回填（startedPid=null）→ 不复位，由 in-flight invoke 的
    // embedded/floating/error 终态收敛（main 侧 15s 窗口超时兜底）——否则 foreign/stale
    // 退出广播会误清相位（实测：重入顶替后旧实例滞后退出打断新实例 launching）。
    if (ev.pid === startedPid.value) {
      phase.value = 'idle'
      floatingReason.value = null
      startedPid.value = null
    }
  }
})

// fs watch 推送（main 合并去抖后）→ 重载树；选中文件在盘上被改 → 预览同步刷新
// （播放态也照常刷新，Stop 后树与预览即最新）
const unsubFs = window.shell.onFsEvent(() => {
  void reloadTree()
  if (selectedFile.value !== null) void reloadPreview()
})

async function startEmbed(invoke: () => Promise<Envelope<EmbedResult>>): Promise<void> {
  if (phase.value !== 'idle') return
  errorMsg.value = null
  floatingReason.value = null
  phase.value = 'launching'
  try {
    const res = await invoke()
    if (res.c !== 0) throw new ShellError(res.c, res.message)
    startedPid.value = res.data.pid
    if (res.data.mode === 'embedded') {
      phase.value = 'embedded'
    } else {
      // 官方同款降级：浮动窗口，Godot 继续运行
      phase.value = 'floating'
      floatingReason.value = res.data.reason
    }
  } catch (e) {
    phase.value = 'error'
    errorMsg.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  }
}

/** 头部 Play：整项目实机运行（embed 无载荷 = 现有实机试玩语义）。 */
function playProject(): void {
  void startEmbed(() => window.shell.embed())
}

/** 场景卡 Play：直跑项目内指定场景并收编（embed {scenePath}；scenePath 为树给出的 POSIX 相对路径）。 */
function playScene(): void {
  if (selectedScene.value === null) return
  const scenePath = selectedScene.value.path
  void startEmbed(() => window.shell.embed({ scenePath }))
}

async function stop(): Promise<void> {
  if (phase.value === 'idle') return
  const prev = phase.value
  phase.value = 'idle'
  floatingReason.value = null
  startedPid.value = null
  const res = await window.shell.release()
  if (res.c !== 0) {
    // E_NOT_EMBEDDED（godot 已自退）等回落态无害；其余恢复原相位并结构化展示
    if (res.c !== 'E_NOT_EMBEDDED') {
      phase.value = prev
      errorMsg.value = `${res.c}: ${res.message}`
      return
    }
  }
  errorMsg.value = null
}

onBeforeUnmount(() => {
  unsubShell()
  unsubFs()
  // 卸载自动 release（防孤儿收编窗口；fire-and-forget——进程退出路径主进程兜底）
  if (phase.value === 'embedded' || phase.value === 'floating' || phase.value === 'launching') {
    void window.shell.release()
  }
})
</script>

<template>
  <aside class="flex h-full min-w-0 flex-col">
    <!-- 头部：标题居左；手动刷新 + Play/Stop 互斥 toggle（整项目运行）居右 -->
    <div class="flex flex-none items-center justify-between p-3">
      <span class="text-[11px] font-medium text-muted-foreground">文件 · {{ fileCount }}</span>
      <div class="flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              data-testid="tree-refresh"
              variant="ghost"
              class="size-7 rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground [&_svg]:size-3"
              :disabled="treeLoading"
              @click="reloadTree"
            >
              <RefreshCw :class="treeLoading ? 'animate-spin motion-reduce:animate-none' : ''" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新文件树</TooltipContent>
        </Tooltip>
        <Tooltip v-if="phase === 'idle' || phase === 'error'">
          <TooltipTrigger as-child>
            <Button
              data-testid="preview-play"
              class="size-7 rounded-md p-0 [&_svg]:size-3.5"
              @click="playProject"
            >
              <Play />
            </Button>
          </TooltipTrigger>
          <TooltipContent>运行整项目（实机）</TooltipContent>
        </Tooltip>
        <Tooltip v-else>
          <TooltipTrigger as-child>
            <Button
              data-testid="preview-stop"
              variant="outline"
              class="size-7 rounded-md border-destructive/50 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive [&_svg]:size-3"
              @click="stop"
            >
              <Square />
            </Button>
          </TooltipTrigger>
          <TooltipContent>停止</TooltipContent>
        </Tooltip>
      </div>
    </div>

    <!-- 播放态：树/预览两列隐藏，整宽让给收编 stage -->
    <div v-if="showStage" class="mx-3 mb-3 min-h-0 flex-1 overflow-hidden rounded-md bg-black">
      <div ref="el" class="relative h-full">
        <!-- 启动/降级覆盖层（pointer-events 关闭，不挡收编窗口输入） -->
        <div
          v-if="phase === 'launching' || phase === 'floating'"
          class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2"
        >
          <span v-if="phase === 'launching'" class="flex items-center gap-2 text-xs text-foreground">
            <span class="size-2 animate-pulse rounded-full bg-chart-2 motion-reduce:animate-none" />
            正在启动实机…
          </span>
          <p v-else class="px-4 text-center text-[11px] leading-4 text-chart-3">
            收编失败，已降级浮动窗口（Godot 继续运行）：{{ floatingReason }}
          </p>
        </div>
      </div>
    </div>

    <!-- 空闲态：左树列 + 右预览区（可拖拽分栏，比例持久化） -->
    <ResizablePanelGroup v-else direction="horizontal" class="min-h-0 flex-1" auto-save-id="file-manager-layout">
      <!-- 左树列：装载失败结构化展示（code: message），不吞 -->
      <ResizablePanel id="fm-tree" :default-size="50" :min-size="25" :max-size="72">
        <div class="flex h-full min-h-0 flex-col">
          <div v-if="loadError !== null" class="px-3 py-4">
            <Alert variant="destructive" class="rounded-md px-2 py-1 text-[11px] leading-relaxed">
              <span>
                <TriangleAlert class="mr-1 inline size-3 align-[-2px]" />
                {{ loadError }}
              </span>
            </Alert>
          </div>
          <!-- 装载骨架（图标位 + 行文本，树行密度）：仅首载（无数据）展示，重载保留旧树防闪烁 -->
          <div v-else-if="treeLoading && tree.length === 0" class="flex flex-col gap-2 px-3 py-3" aria-busy="true">
            <div v-for="i in 7" :key="i" class="flex items-center gap-2" :style="{ paddingLeft: `${(i % 4) * 10}px` }">
              <Skeleton class="size-3.5 shrink-0 rounded-md" />
              <Skeleton :class="i % 3 === 0 ? 'h-3.5 w-3/5' : 'h-3.5 w-2/5'" />
            </div>
          </div>
          <div v-else-if="tree.length === 0" class="flex-1 px-3 py-8 text-[11px] leading-relaxed text-muted-foreground">
            项目暂无文件
          </div>
          <Scroll v-else class="min-h-0 flex-1" viewport-class="pb-1">
            <FileTreeItem
              v-for="node in tree"
              :key="node.path"
              :node="node"
              :depth="0"
              :selected-path="selectedFile?.path ?? null"
              @select="onSelect"
            />
          </Scroll>
        </div>
      </ResizablePanel>

      <ResizableHandle />

      <!-- 右预览区：启动错误 / 文本（fs:read，超限截断标记）/ 图片（dataUrl）/ 场景卡（Play + 文本）/ 占位 -->
      <ResizablePanel id="fm-preview" :min-size="28">
        <div class="flex h-full min-h-0 flex-col">
          <!-- 整项目启动错误（error 相位与空闲态共存：头部 Play 可直接重试） -->
          <div v-if="phase === 'error'" class="flex flex-1 items-center justify-center p-6">
            <p class="text-center text-xs text-destructive">
              <TriangleAlert class="mr-1 inline size-3 align-[-2px]" />
              {{ errorMsg }}
            </p>
          </div>
          <template v-else-if="selectedFile !== null && preview.status !== 'idle'">
            <div class="path-tail px-3 pb-1 pt-3 text-[10px] text-muted-foreground/80">
              <span class="text-foreground">{{ selectedFile.name }}</span>
              {{ selectedFile.path }}
            </div>

            <!-- 读取失败（结构化 code: message；类型不支持已分流为占位态，不进这里） -->
            <div v-if="preview.status === 'error'" class="px-3 pt-2">
              <Alert variant="destructive" class="rounded-md px-2 py-1 text-[11px] leading-relaxed">
                <span>
                  <TriangleAlert class="mr-1 inline size-3 align-[-2px]" />
                  {{ preview.message }}
                </span>
              </Alert>
            </div>

            <!-- 读取中骨架（内容行密度） -->
            <div v-else-if="preview.status === 'loading'" class="flex flex-col gap-2 px-3 py-3" aria-busy="true">
              <Skeleton v-for="i in 6" :key="i" :class="i % 2 === 0 ? 'h-3 w-4/5' : 'h-3 w-2/3'" />
            </div>

            <!-- 类型白名单外（二进制 / 未知扩展名） -->
            <div v-else-if="preview.status === 'unsupported'" class="flex flex-1 items-center justify-center p-6">
              <p class="text-center text-xs text-muted-foreground">该类型文件暂不支持预览</p>
            </div>

            <!-- 图片：等比缩放置中（object-contain，不裁切不溢出） -->
            <div v-else-if="preview.status === 'image'" class="flex min-h-0 flex-1 flex-col">
              <p class="flex-none px-3 pb-1 text-[10px] text-muted-foreground/80">{{ formatSize(preview.size) }}</p>
              <div class="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
                <img :src="preview.dataUrl" :alt="selectedFile.name" class="max-h-full max-w-full object-contain" />
              </div>
            </div>

            <!-- 文本：场景 = Play 工具行 + 内容；普通文本 = meta 行 + 内容（等宽、长行折行） -->
            <div v-else-if="preview.status === 'text'" class="flex min-h-0 flex-1 flex-col">
              <div v-if="selectedScene !== null" class="flex flex-none items-center gap-2 px-3 py-2">
                <Button data-testid="scene-play" size="sm" class="gap-1.5 px-3 text-xs" @click="playScene">
                  <Play class="size-3" />
                  运行该场景
                </Button>
                <p class="text-[10px] leading-4 text-muted-foreground">实机运行该场景（可交互），不是静态快照</p>
              </div>
              <p class="flex-none px-3 pb-1 text-[10px] text-muted-foreground/80">
                {{ formatSize(preview.size) }}
                <span v-if="preview.truncated" class="text-chart-3">· 超 512KB 已截断，仅展示前缀</span>
              </p>
              <Scroll class="min-h-0 flex-1" viewport-class="px-3 pb-3">
                <pre class="whitespace-pre-wrap break-all font-mono text-[11px] leading-4 text-foreground/90">{{ preview.content }}</pre>
              </Scroll>
            </div>
          </template>

          <div v-else class="flex flex-1 items-center justify-center p-6">
            <p class="text-center text-xs text-muted-foreground">选择文件以预览</p>
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  </aside>
</template>
