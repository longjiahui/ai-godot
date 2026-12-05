<script setup lang="ts">
/**
 * 实机游戏预览（workspace 右列）：场景选择 + Play/Stop 互斥 + 实机 stage。
 * - 场景选择：头部 Select 列出本窗项目内全部场景文件（清单 = fs:tree 派生，见 composables/useProjectScenes）；
 *   选中场景时 Play = 直跑该场景（embed {scenePath}），未选场景 = 跑整项目（embed 无载荷）。
 *   清单随 fs:events 推送实时刷新（main 侧合并去抖）；watch 失效时用刷新按钮手动兜底。
 * - 真实接线 = main 进程 embed 通道（官方 --wid 收编，PLAN §M0 机制）：
 *   - Play = 收编本窗绑定项目；运行态与页面操作解耦（切会话不打断，Stop/删项目/壳退出才终止）；
 *   - stage div 经 useStageFollow 帧采样上报矩形（streamId+seq 单调），主进程 SetWindowPos 跟随；
 *   - floating = 官方同款降级（Godot 继续运行，展示降级原因）；godot-exit 事件回 idle；
 *   - 组件卸载自动 release（防孤儿窗口）；embed 幂等（重入先停旧实例，主进程保证）。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { Play, RefreshCw, Square, TriangleAlert } from 'lucide-vue-next'
import { useStageFollow } from '@/stage/useStageFollow'
import { ShellError } from '@/lib/shell'
import { loadProjectScenes, type ProjectScene } from '@/composables/useProjectScenes'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ShellEvent } from '../../../shared/ipc'

type Phase = 'idle' | 'launching' | 'embedded' | 'floating' | 'error'

/** 「整项目」选项哨兵（SelectItem 禁空串；场景路径恒 POSIX 相对路径，不会与之冲突）。 */
const PROJECT_TARGET = '__project__'

/* ----------------------------- 场景清单数据面（fs:tree 派生） ----------------------------- */

const scenes = ref<ProjectScene[]>([])
const scenesLoading = ref(false)
const scenesError = ref<string | null>(null)
/** 选中的场景路径（null = 跑整项目） */
const selectedScene = ref<string | null>(null)

async function reloadScenes(): Promise<void> {
  scenesLoading.value = true
  try {
    const list = await loadProjectScenes()
    scenes.value = list
    scenesError.value = null
    // 选中场景已从磁盘消失（删除/改名）→ 回落整项目（Play 语义不悬空）
    if (selectedScene.value !== null && !list.some((s) => s.path === selectedScene.value)) {
      selectedScene.value = null
    }
  } catch (e) {
    scenesError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    scenesLoading.value = false
  }
}
void reloadScenes()

/** Select 当前值（哨兵 = 整项目） */
const sceneTarget = computed(() => selectedScene.value ?? PROJECT_TARGET)
/** 触发器 title（完整场景路径；选中态文案由 SelectValue 从选项注册表回显） */
const sceneTargetLabel = computed(() => {
  if (selectedScene.value === null) return '整项目'
  return scenes.value.find((s) => s.path === selectedScene.value)?.path ?? selectedScene.value
})

function onSelectScene(value: string): void {
  selectedScene.value = value === PROJECT_TARGET ? null : value
}

/* ----------------------------- 收编状态机 ----------------------------- */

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
    // godot-exit 按窗广播：只复位「本组件启动的实例」（pid 回填自 embed 结果）。
    // launching 期自身 pid 尚未回填（startedPid=null）→ 不复位，由 in-flight invoke 的
    // embedded/floating/error 终态收敛（main 侧 15s 窗口超时兜底）——foreign/stale
    // 退出广播不得误清相位（实测：重入顶替后旧实例滞后退出打断新实例 launching）。
    if (ev.pid === startedPid.value) {
      phase.value = 'idle'
      floatingReason.value = null
      startedPid.value = null
    }
  }
})

// fs watch 推送（main 合并去抖后）→ 场景清单重载（场景增删即时反映到选择器）
const unsubFs = window.shell.onFsEvent(() => {
  void reloadScenes()
})

/** Play：选中场景 → 直跑该场景并收编；未选 → 跑整项目（embed 无载荷）。 */
async function play(): Promise<void> {
  if (phase.value !== 'idle') return
  errorMsg.value = null
  floatingReason.value = null
  phase.value = 'launching'
  const scene = selectedScene.value
  try {
    const res = await window.shell.embed(scene === null ? undefined : { scenePath: scene })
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
    <!-- 头部：标题居左；场景选择 + 清单刷新 + Play/Stop 互斥 toggle 居右 -->
    <div class="flex flex-none items-center justify-between gap-2 p-3">
      <span class="text-[11px] font-medium text-muted-foreground">实机预览</span>
      <div class="flex min-w-0 items-center gap-1">
        <!-- 场景选择器：列出本窗项目全部场景文件；未选 = 跑整项目 -->
        <Select :model-value="sceneTarget" @update:model-value="(v) => { if (typeof v === 'string') onSelectScene(v) }">
          <Tooltip>
            <TooltipTrigger as-child>
              <SelectTrigger data-testid="scene-select" class="h-7 max-w-48 gap-1 rounded-md px-2 text-[11px]">
                <!-- 必须用 SelectValue：它注册 valueElement（item-aligned 定位的参照）；自绘 span 会让下拉落在视口角落 -->
                <SelectValue :title="sceneTargetLabel" />
              </SelectTrigger>
            </TooltipTrigger>
            <TooltipContent>选择实机运行的场景（不选 = 整项目）</TooltipContent>
          </Tooltip>
          <SelectContent class="max-w-80">
            <SelectItem :value="PROJECT_TARGET" class="text-xs">整项目</SelectItem>
            <SelectItem v-for="s in scenes" :key="s.path" :value="s.path" class="font-mono text-xs">
              {{ s.path }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              data-testid="scene-refresh"
              variant="ghost"
              class="size-7 rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground [&_svg]:size-3"
              :disabled="scenesLoading"
              @click="reloadScenes"
            >
              <RefreshCw :class="scenesLoading ? 'animate-spin motion-reduce:animate-none' : ''" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新场景清单</TooltipContent>
        </Tooltip>
        <Tooltip v-if="phase === 'idle' || phase === 'error'">
          <TooltipTrigger as-child>
            <Button data-testid="preview-play" class="size-7 rounded-md p-0 [&_svg]:size-3.5" @click="play">
              <Play />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{{ selectedScene === null ? '运行整项目（实机）' : `运行场景 ${selectedScene}（实机）` }}</TooltipContent>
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

    <!-- 场景清单装载失败（结构化 code: message，不吞） -->
    <p v-if="scenesError !== null" class="flex-none px-3 pb-2 text-[10px] leading-4 text-destructive">
      <TriangleAlert class="mr-1 inline size-3 align-[-2px]" />
      {{ scenesError }}
    </p>

    <!-- 实机 stage：被收编窗口的宿主矩形（唯一跟随入口 = useStageFollow 本元素帧采样） -->
    <div class="mx-3 mb-3 min-h-0 flex-1 overflow-hidden rounded-md bg-black">
      <div v-if="!showStage" ref="el" class="flex h-full items-center justify-center p-6">
        <p class="text-center text-xs text-muted-foreground">
          <template v-if="phase === 'error'">
            <TriangleAlert class="mr-1 inline size-3 align-[-2px] text-destructive" />
            {{ errorMsg }}
          </template>
          <template v-else-if="scenes.length === 0">
            <Play class="mr-1 inline size-3 align-[-2px]" />
            项目暂无场景文件，Play 运行整项目
          </template>
          <template v-else>
            <Play class="mr-1 inline size-3 align-[-2px]" />
            Play 运行{{ selectedScene === null ? '整项目' : '选中场景' }}（实机）
          </template>
        </p>
      </div>
      <!-- 收编态：占位 div 挂载（Godot owned 窗口由主进程对齐此矩形）；hint 覆盖层 pointer-events 关闭 -->
      <div v-else ref="el" class="relative h-full">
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
  </aside>
</template>
