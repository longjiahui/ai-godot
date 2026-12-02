<script setup lang="ts">
// workspace 页（projectId 窗口绑定）：左列（SessionSidebar）｜ 舞台（agent chat）｜ 右列（FileManager）。
// 项目配套由 main 随窗启动（gateway + editor 常驻，状态徽标经 app:companion-status 推送）；
// 会话/对话/实机全部绑定本窗项目（不可切换；切换项目 = 回 manager 开别的窗）。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { CircleDot, LoaderCircle } from 'lucide-vue-next'
import { AuiProvider } from '@assistant-ui/vue'
import FileManager from '@/components/FileManager.vue'
import SessionSidebar from '@/components/SessionSidebar.vue'
import StageMessages from '@/components/StageMessages.vue'
import StagePromptInput from '@/components/StagePromptInput.vue'
import { Badge } from '@/components/ui/badge'
import { useWorkspace } from '@/composables/useWorkspace'
import { useStageChat } from '@/composables/useStageChat'
import { callShell } from '@/lib/shell'

const { selectedSession, loadSessions } = useWorkspace()
const { config } = useStageChat()

// 本窗项目 id（窗口绑定；main 侧配套与会话均以此为准）
const projectId = new URLSearchParams(window.location.search).get('projectId') ?? ''

/** 配套状态（main 广播 app:companion-status，按 projectId 过滤本窗）。 */
const companion = ref<{ gateway: 'starting' | 'ready' | 'error'; editor: 'starting' | 'ready' | 'error'; detail: string | null }>({
  gateway: 'starting',
  editor: 'starting',
  detail: null
})
let unsubStatus: (() => void) | null = null
const companionOk = computed(() => companion.value.gateway === 'ready' && companion.value.editor === 'ready')

/** 配套分量徽标配色：ready = 绿调（chart-2）、starting = 次级、error = 红调（destructive 淡底）。 */
function companionBadgeClass(s: 'starting' | 'ready' | 'error'): string {
  if (s === 'ready') return 'border-transparent bg-chart-2/15 text-chart-2'
  if (s === 'error') return 'border-transparent bg-destructive/15 text-destructive'
  return 'border-transparent bg-secondary text-secondary-foreground'
}

onMounted(() => {
  unsubStatus = window.shell.onCompanionStatus((status) => {
    if (status.projectId === projectId) companion.value = { gateway: status.gateway, editor: status.editor, detail: status.detail }
  })
  // 刷新/重载重播：main 是配套状态单源，renderer 本地投影归零后这里回填当前真实值；
  // 与上方订阅配合覆盖「先变后挂」与「先挂后变」两个方向
  void callShell(window.shell.appCompanionStatusOf())
    .then((status) => {
      if (status !== null && status.projectId === projectId) {
        companion.value = { gateway: status.gateway, editor: status.editor, detail: status.detail }
      }
    })
    .catch(() => {
      // 拉取失败保持 starting 初始态：随后续状态推送纠正，不阻塞壳渲染
    })
  void loadSessions().catch(() => {
    // 装载失败：lastError 已带结构化信息（侧栏横幅展示），不阻塞壳渲染
  })
})
onBeforeUnmount(() => {
  unsubStatus?.()
})
</script>

<template>
  <div class="flex h-full flex-col bg-background text-foreground">
    <div class="flex min-h-0 flex-1">
      <!-- 左列：会话侧栏（项目由窗口绑定） -->
      <div class="flex w-64 flex-none flex-col border-r border-border bg-card/40">
        <SessionSidebar />
      </div>

      <!-- 舞台整体 = 一整块背景（dark #0B0F14 / light #f5f7fa，随令牌） -->
      <main class="flex min-w-0 flex-1 flex-col bg-background">
        <!-- 配套状态条（gateway/editor 分量徽标；失败显 detail） -->
        <div
          class="flex flex-none flex-wrap items-center gap-1.5 px-6 pt-3 text-[11px] text-muted-foreground"
          data-testid="companion-status"
        >
          <LoaderCircle v-if="!companionOk && companion.detail === null" class="size-3 animate-spin motion-reduce:animate-none" />
          <CircleDot v-else class="size-3" aria-hidden="true" />
          <span>项目配套</span>
          <Badge :class="companionBadgeClass(companion.gateway)" class="px-1.5 font-mono text-[10px] leading-4">
            gateway {{ companion.gateway }}
          </Badge>
          <Badge :class="companionBadgeClass(companion.editor)" class="px-1.5 font-mono text-[10px] leading-4">
            editor {{ companion.editor }}
          </Badge>
          <span v-if="companion.detail !== null" class="text-chart-3">{{ companion.detail }}</span>
        </div>

        <template v-if="selectedSession">
          <div class="px-6 pb-3 pt-2 text-[11px] text-muted-foreground">
            当前会话：<span class="text-foreground">{{ selectedSession.title }}</span>
          </div>
          <!-- key = session id：切换会话强制重建 stage 子树（composer/滚动/渲染态全部全新） -->
          <AuiProvider :key="selectedSession.id" :config="config">
            <StageMessages />
            <StagePromptInput />
          </AuiProvider>
        </template>
        <div v-else class="flex flex-1 items-center justify-center p-6">
          <p class="text-center text-xs text-muted-foreground">在左侧选择会话，向 agent 下达指令</p>
        </div>
      </main>

      <!-- 右列：文件管理器（真实文件树 + 场景预览/整项目运行双入口；GamePreview 卸载留盘可换回） -->
      <FileManager />
    </div>
  </div>
</template>
