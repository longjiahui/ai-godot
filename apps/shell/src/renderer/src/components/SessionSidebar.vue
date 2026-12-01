<script setup lang="ts">
/**
 * 会话侧栏（左列下部，ProjectSelector 之下）：纯会话列表。
 * header = 「会话 · N」+ 新建（draft 占位，单占位语义）；行 = 运行指示 + 标题 + hover 归档；
 * footer = 主题切换（持久化）。项目相关操作全部在 ProjectSelectDialog。
 * 运行中禁止切换会话（switchBlocked 单源阻断 + 行禁用提示）。
 */
import { ref } from 'vue'
import { Archive, LoaderCircle, MessageSquarePlus, Moon, Sun } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { ShellError, useProjects, useTheme } from '@/composables/useProjects'

const {
  sessions,
  selectedProject,
  selectedSessionId,
  selectSession,
  createDraftSession,
  archiveSession,
  runningThreadId,
  switchBlocked,
  loadingSessions,
  lastError
} = useProjects()
const { isDark, toggleTheme } = useTheme()

async function openNewSession(): Promise<void> {
  if (selectedProject.value === null) return
  createDraftSession()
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
      <button
        data-testid="session-new"
        class="inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        :disabled="selectedProject === null || switchBlocked"
        :title="selectedProject === null ? '先选择项目' : switchBlocked ? '会话运行中' : '新建会话'"
        @click="openNewSession"
      >
        <MessageSquarePlus class="size-3.5" />
        新建
      </button>
    </div>

    <!-- 结构化错误横幅（信封 c 分流语义；下一次成功操作清空） -->
    <p
      v-if="lastError !== null"
      data-testid="sidebar-error"
      class="mx-3 mb-1 flex-none rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10px] leading-4 text-destructive"
      :title="lastError.code"
    >
      {{ lastError.code }}：{{ lastError.message }}
    </p>

    <ul v-if="sessions.length > 0" class="min-h-0 flex-1 overflow-y-auto pb-1">
      <li v-for="session in sessions" :key="session.id">
        <div
          data-testid="session-row"
          class="group/row relative flex w-full cursor-pointer items-center gap-2 py-1.5 pl-6 pr-3 text-left transition-colors"
          :class="
            session.id === selectedSessionId
              ? 'bg-accent text-accent-foreground'
              : switchBlocked && session.id !== selectedSessionId
                ? 'cursor-not-allowed opacity-50 hover:bg-transparent'
                : 'hover:bg-accent/50'
          "
          role="button"
          tabindex="0"
          :aria-current="session.id === selectedSessionId ? 'true' : undefined"
          :title="switchBlocked && session.id !== selectedSessionId ? '会话运行中，暂不可切换' : undefined"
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
            <button
              class="icon-btn"
              :aria-label="`归档 ${session.title}`"
              :title="`归档 ${session.title}`"
              @click.stop="openArchive(session.id, session.title)"
            >
              <Archive class="size-3" />
            </button>
          </div>
        </div>
      </li>
    </ul>

    <div v-else class="flex-1 px-3 py-8 text-[11px] leading-relaxed text-muted-foreground">
      <template v-if="loadingSessions">加载中…</template>
      <template v-else-if="selectedProject === null">在上方选择一个项目。</template>
      <template v-else>暂无会话，点击「新建」开始。</template>
    </div>

    <!-- 侧栏底部：主题切换居右（padding 自撑，不定义固定高）；选择持久化 localStorage -->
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
