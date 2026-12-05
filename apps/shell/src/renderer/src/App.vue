<script setup lang="ts">
// workspace 页（projectId 窗口绑定）：三栏可拖拽分栏（reka Splitter）＝ 左列（SessionSidebar）
// ｜ 舞台（agent chat）｜ 右列（GamePreview 实机预览 + 场景选择）；比例经 autoSaveId 持久化到 localStorage。
// 项目配套由 main 随窗启动（gateway + editor 常驻）：loading / ready 一律静默（无 UI），
// 仅失败时在舞台顶部显错误横幅（分量态 + detail）；状态经 app:companion-status 推送。
// 会话/对话/实机全部绑定本窗项目（不可切换；切换项目 = 回 manager 开别的窗）。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CircleDot } from 'lucide-vue-next'
import { AuiProvider } from '@assistant-ui/vue'
import GamePreview from '@/components/GamePreview.vue'
import SessionSidebar from '@/components/SessionSidebar.vue'
import StageMessages from '@/components/StageMessages.vue'
import StagePromptInput from '@/components/StagePromptInput.vue'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useWorkspace } from '@/composables/useWorkspace'
import { useStageChat } from '@/composables/useStageChat'
import { callShell } from '@/lib/shell'

const { selectedSession, loadSessions } = useWorkspace()
const { config } = useStageChat()

// 本窗项目 id（窗口绑定；main 侧配套与会话均以此为准）
const projectId = new URLSearchParams(window.location.search).get('projectId') ?? ''

/** 配套状态（main 广播 app:companion-status，按 projectId 过滤本窗）；UI 只消费 error 态。 */
const companion = ref<{ gateway: 'starting' | 'ready' | 'error'; editor: 'starting' | 'ready' | 'error'; detail: string | null }>({
  gateway: 'starting',
  editor: 'starting',
  detail: null
})
let unsubStatus: (() => void) | null = null
const companionError = () => companion.value.gateway === 'error' || companion.value.editor === 'error'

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
    <!-- 三栏分栏：布局类挂在面板内的包裹元素（ResizablePanel 是纯透传件）；
         分隔线由 ResizableHandle 的 bg-border 承担，列自身不再画 border -->
    <ResizablePanelGroup direction="horizontal" class="min-h-0 flex-1" auto-save-id="workspace-layout">
      <!-- 左列：会话侧栏（项目由窗口绑定） -->
      <ResizablePanel id="sidebar" :default-size="18" :min-size="12" :max-size="32">
        <div class="flex h-full min-h-0 flex-col bg-card/40">
          <SessionSidebar />
        </div>
      </ResizablePanel>

      <ResizableHandle />

      <!-- 舞台整体 = 一整块背景（dark #0B0F14 / light #f5f7fa，随令牌） -->
      <ResizablePanel id="stage" :default-size="52" :min-size="35">
        <main class="flex h-full min-w-0 flex-col bg-background">
          <!-- 配套失败横幅：仅 error 时出现（loading/ready 静默无 UI），显分量态 + detail -->
          <div
            v-if="companionError()"
            class="flex flex-none items-center gap-2 border-b border-destructive/20 bg-destructive/10 px-6 py-1.5 text-[11px] text-destructive"
            data-testid="companion-error"
          >
            <CircleDot class="size-3 flex-none" aria-hidden="true" />
            <span class="flex-none">项目配套异常：gateway {{ companion.gateway }} / editor {{ companion.editor }}</span>
            <span v-if="companion.detail !== null" class="truncate" :title="companion.detail">{{ companion.detail }}</span>
          </div>

          <template v-if="selectedSession">
            <div class="px-6 pb-3 pt-3 text-[11px] text-muted-foreground">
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
      </ResizablePanel>

      <ResizableHandle />

      <!-- 右列：实机预览（场景选择器 + Play/Stop 收编；文件树/预览面板已移除） -->
      <ResizablePanel id="preview" :default-size="30" :min-size="18" :max-size="48">
        <GamePreview />
      </ResizablePanel>
    </ResizablePanelGroup>
  </div>
</template>
