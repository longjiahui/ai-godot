<script setup lang="ts">
/**
 * chat 会话列表（M3）：横向会话条（chips）+ 新建/重命名/删除。
 * 数据源 = IPC chat:threads:*（main → gateway SQLite，SSOT）；切换经 replaceProjection
 * 整体替换 ChatPanel 投影。run 进行中 main 拒绝写操作（E_CHAT_RUNNING），错误就地展示。
 */
import { onMounted, ref } from 'vue'
import { unwrapEnvelope, type ChatThreadMeta } from '../../../../shared/ipc'
import { currentThreadId, replaceProjection } from '../store'

const threads = ref<ChatThreadMeta[]>([])
const threadError = ref<string | null>(null)
const busy = ref(false)

async function reload(): Promise<void> {
  try {
    threads.value = unwrapEnvelope(await window.shell.chatThreadsList())
    threadError.value = null
  } catch (e) {
    threadError.value = e instanceof Error ? e.message : String(e)
  }
}

async function run(op: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await op()
    threadError.value = null
  } catch (e) {
    threadError.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function select(id: string): void {
  void run(async () => {
    const payload = unwrapEnvelope(await window.shell.chatThreadsSelect(id))
    replaceProjection(payload.messages)
    currentThreadId.value = payload.thread.id
  })
}

function createThread(): void {
  void run(async () => {
    const meta = unwrapEnvelope(await window.shell.chatThreadsNew())
    await reload()
    const payload = unwrapEnvelope(await window.shell.chatThreadsSelect(meta.id))
    replaceProjection(payload.messages)
    currentThreadId.value = meta.id
  })
}

function rename(t: ChatThreadMeta): void {
  const title = window.prompt('重命名会话', t.title)
  if (title === null || title.trim() === '') return
  void run(async () => {
    unwrapEnvelope(await window.shell.chatThreadsRename(t.id, title.trim()))
    await reload()
  })
}

function remove(t: ChatThreadMeta): void {
  if (!window.confirm(`删除会话「${t.title}」？（消息快照不可恢复）`)) return
  void run(async () => {
    unwrapEnvelope(await window.shell.chatThreadsDelete(t.id))
    if (currentThreadId.value === t.id) {
      currentThreadId.value = null
      replaceProjection([])
    }
    await reload()
  })
}

onMounted(() => {
  void reload()
})
</script>

<template>
  <div class="threads">
    <div class="threads__bar">
      <button
        v-for="t in threads"
        :key="t.id"
        class="threads__chip"
        :class="{ 'threads__chip--active': t.id === currentThreadId }"
        :title="`${t.title}（双击重命名）`"
        :disabled="busy"
        @click="select(t.id)"
        @dblclick="rename(t)"
      >
        <span class="threads__title">{{ t.title }}</span>
        <span class="threads__del" title="删除会话" @click.stop="remove(t)">×</span>
      </button>
      <button class="threads__new" :disabled="busy" title="新建会话" @click="createThread">＋</button>
    </div>
    <div v-if="threadError !== null" class="threads__error">{{ threadError }}</div>
  </div>
</template>

<style scoped>
.threads {
  flex: 0 0 auto;
}
.threads__bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 0;
  overflow-x: auto;
}
.threads__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 140px;
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 999px;
  background: transparent;
  color: inherit;
  padding: 3px 8px 3px 10px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.threads__chip--active {
  border-color: #7aa2f7;
  color: #9ab6f9;
}
.threads__title {
  overflow: hidden;
  text-overflow: ellipsis;
}
.threads__del {
  opacity: 0.55;
  padding: 0 2px;
}
.threads__del:hover {
  opacity: 1;
  color: #d97a7a;
}
.threads__new {
  flex: 0 0 auto;
  border: 1px dashed var(--anfo-border, #3c3c44);
  border-radius: 999px;
  background: transparent;
  color: inherit;
  width: 26px;
  height: 24px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.threads__new:disabled,
.threads__chip:disabled {
  opacity: 0.4;
  cursor: default;
}
.threads__error {
  padding: 4px 10px;
  font-size: 12px;
  color: #e0a0a0;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
