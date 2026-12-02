<script setup lang="ts">
/**
 * 会话侧栏（workspace 左列，纯会话列表）：项目由窗口绑定（无选择器）。
 * header = 「会话 · N」+ 新建（draft 占位，单占位语义）；行 = 运行指示 + 标题 + hover 归档；
 * footer = 设置入口（常规/连接/MCP/技能，主题切换在常规页）。run 进行中可自由切换会话
 * （事件按 threadId 分流不串台，切回在途会话以附加模式续流）；仅归档/删除运行中会话被拒。
 */
import { Archive, LoaderCircle, MessageSquarePlus, Settings } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { Scroll } from '@/components/anfo'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ShellError } from '@/lib/shell'
import { useWorkspace } from '@/composables/useWorkspace'

const {
  sessions,
  selectedSessionId,
  selectSession,
  createDraftSession,
  archiveSession,
  runningThreadId,
  loadingSessions,
  lastError
} = useWorkspace()

function openNewSession(): void {
  createDraftSession()
}

/** 统一设置对话框（常规 / 连接 / MCP / 技能；对话框自管装载/保存/重载全链） */
function openSettings(): void {
  void dialogs.SettingDialog()
}

async function openArchive(id: string, title: string): Promise<void> {
  const result = await dialogs.ConfirmDialog({
    title: '归档会话',
    message: `将「${title}」标记为已归档？会话将从列表隐藏（硬删除入口后续在归档管理提供）。`,
    confirmLabel: '归档',
    danger: true
  })
  if (!(result.type === 'resolve' && 'value' in result && result.value === true)) return
  try {
    await archiveSession(id)
  } catch (e) {
    if (e instanceof ShellError) console.error(`archive session failed: ${e.code}: ${e.message}`)
  }
}
</script>

<template>
  <aside class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="flex flex-none items-center justify-between px-3 pb-1 pt-3">
      <span class="text-[11px] font-medium text-muted-foreground">会话 · {{ sessions.length }}</span>
      <Button
        data-testid="session-new"
        variant="ghost"
        class="h-6 gap-1 rounded-md px-2 text-[11px] text-muted-foreground"
        @click="openNewSession"
      >
        <MessageSquarePlus class="size-3.5" />
        新建
      </Button>
    </div>

    <!-- 结构化错误横幅（信封 c 分流语义；下一次成功操作清空） -->
    <Alert
      v-if="lastError !== null"
      data-testid="sidebar-error"
      variant="destructive"
      class="mx-3 mb-1 flex-none rounded-md px-2 py-1 text-[10px] leading-4"
    >
      {{ lastError.code }}：{{ lastError.message }}
    </Alert>

    <Scroll v-if="sessions.length > 0" class="min-h-0 flex-1" viewport-class="pb-1">
      <ul>
      <li v-for="session in sessions" :key="session.id">
        <div
          data-testid="session-row"
          class="group/row relative flex w-full cursor-pointer items-center gap-2 py-1.5 pl-6 pr-3 text-left transition-colors"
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

          <!-- 运行状态指示：运行中 = 旋转 loader；空闲 = 空心占位圈（runningThreadId 全局单源） -->
          <span class="flex size-3 flex-none items-center justify-center" aria-hidden="true">
            <LoaderCircle
              v-if="session.id === runningThreadId"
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
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  class="size-6 rounded-md text-muted-foreground hover:bg-background hover:text-foreground [&_svg]:size-3"
                  :aria-label="`归档 ${session.title}`"
                  @click.stop="openArchive(session.id, session.title)"
                >
                  <Archive />
                </Button>
              </TooltipTrigger>
              <TooltipContent>归档 {{ session.title }}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </li>
      </ul>
    </Scroll>

    <div v-else class="flex-1 px-3 py-8 text-[11px] leading-relaxed text-muted-foreground">
      <template v-if="loadingSessions">加载中…</template>
      <template v-else>暂无会话，点击「新建」开始。</template>
    </div>

    <!-- 侧栏底部：设置（连接/MCP/技能）+ 主题切换居右（padding 自撑，不定义固定高）；主题选择持久化 localStorage -->
    <div class="flex flex-none items-center justify-end gap-1 p-3">
      <Tooltip>
        <TooltipTrigger as-child>
          <Button variant="ghost" class="h-6 gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground" @click="openSettings">
            <Settings class="size-3.5" />
            设置
          </Button>
        </TooltipTrigger>
        <TooltipContent>设置（连接 / MCP / 技能）</TooltipContent>
      </Tooltip>
      <Button variant="ghost" class="h-6 gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground" @click="toggleTheme">
        <Sun v-if="isDark" class="size-3.5" />
        <Moon v-else class="size-3.5" />
        {{ isDark ? '暗色' : '亮色' }}
      </Button>
    </div>
  </aside>
</template>
