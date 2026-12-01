<script setup lang="ts">
/**
 * 项目管理面板（M3）：项目列表 + 从模板新建 + 试玩/测试。
 * 数据源 = IPC project:*（main → gateway 聚合工具面，同一审计管线）；
 * 试玩经 play 事件交 App 的收编流程（embed {projectId}）。
 */
import { onMounted, ref } from 'vue'
import { unwrapEnvelope, type ProjectInfo } from '../../../shared/ipc'

const emit = defineEmits<{ play: [projectId: string] }>()

const projects = ref<ProjectInfo[]>([])
const panelError = ref<string | null>(null)
const loading = ref(false)
const creating = ref(false)
const newName = ref('')
const newError = ref<string | null>(null)
const testRunning = ref<string | null>(null)
const testResult = ref<Record<string, string>>({})

async function reload(): Promise<void> {
  loading.value = true
  try {
    projects.value = unwrapEnvelope(await window.shell.projectList())
    panelError.value = null
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

function create(): void {
  const name = newName.value.trim()
  if (name === '') {
    newError.value = '项目名不能为空'
    return
  }
  newError.value = null
  creating.value = true
  void (async () => {
    try {
      const res = unwrapEnvelope(await window.shell.projectCreate(name))
      newName.value = ''
      // 建完刷新列表并提示耗时（import/boot 冒烟全过才入库）
      testResult.value = { ...testResult.value, [res.project.id]: `已创建（import ${res.importMs}ms + boot ${res.smokeMs}ms）` }
      await reload()
    } catch (e) {
      newError.value = e instanceof Error ? e.message : String(e)
    } finally {
      creating.value = false
    }
  })()
}

function play(id: string): void {
  emit('play', id)
}

function runTests(id: string): void {
  if (testRunning.value !== null) return
  testRunning.value = id
  void (async () => {
    try {
      const res = unwrapEnvelope(await window.shell.projectTestRun(id))
      testResult.value = { ...testResult.value, [id]: `测试通过 ${res.passed} passed / ${res.failed} failed（${res.durationMs}ms）` }
    } catch (e) {
      testResult.value = { ...testResult.value, [id]: `测试失败: ${e instanceof Error ? e.message : String(e)}` }
    } finally {
      testRunning.value = null
    }
  })()
}

onMounted(() => {
  void reload()
})
</script>

<template>
  <div class="projects">
    <div class="projects__head">
      <span class="projects__label">项目</span>
      <span class="spacer" />
      <button class="projects__refresh" :disabled="loading" title="刷新" @click="reload">⟳</button>
    </div>

    <div class="projects__create">
      <input v-model="newName" class="projects__name" placeholder="新项目名（从 minimal-2d 模板）" @keydown.enter="create" />
      <button class="projects__btn" :disabled="creating || newName.trim() === ''" @click="create">
        {{ creating ? '创建中…' : '新建' }}
      </button>
    </div>
    <div v-if="newError !== null" class="projects__err">{{ newError }}</div>

    <div class="projects__list">
      <div v-for="p in projects" :key="p.id" class="projects__item">
        <div class="projects__name-row">
          <span class="projects__title" :title="p.path">{{ p.name }}</span>
          <span class="spacer" />
          <button class="projects__btn projects__btn--play" :disabled="testRunning !== null" @click="play(p.id)">试玩</button>
          <button class="projects__btn" :disabled="testRunning !== null" @click="runTests(p.id)">
            {{ testRunning === p.id ? '测试中…' : '测试' }}
          </button>
        </div>
        <div v-if="testResult[p.id] !== undefined" class="projects__note">
          {{ testResult[p.id] }}
        </div>
      </div>
      <div v-if="projects.length === 0 && !loading" class="projects__empty">
        还没有项目。在上方输入名称新建，或直接在右侧对话里让 agent 建。
      </div>
    </div>

    <div v-if="panelError !== null" class="projects__err">{{ panelError }}</div>
  </div>
</template>

<style scoped>
.projects {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  font-size: 13px;
}
.projects__head {
  display: flex;
  align-items: center;
  padding: 10px 12px 6px;
}
.projects__label {
  font-weight: 600;
  letter-spacing: 0.05em;
  opacity: 0.85;
}
.spacer {
  flex: 1;
}
.projects__refresh {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 14px;
  opacity: 0.7;
}
.projects__refresh:hover {
  opacity: 1;
}
.projects__create {
  display: flex;
  gap: 6px;
  padding: 0 12px 6px;
}
.projects__name {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 6px;
  color: inherit;
  padding: 5px 8px;
  font-size: 13px;
}
.projects__btn {
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  padding: 5px 10px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.projects__btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.projects__btn--play {
  border-color: #5a8f5a;
  color: #9fd39f;
}
.projects__list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 8px;
}
.projects__item {
  border: 1px solid var(--anfo-border, #3c3c44);
  border-radius: 8px;
  padding: 8px 10px;
  margin: 6px 4px;
}
.projects__name-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.projects__title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.projects__note {
  margin-top: 6px;
  font-size: 12px;
  opacity: 0.75;
  white-space: pre-wrap;
  word-break: break-all;
}
.projects__empty {
  padding: 12px;
  opacity: 0.6;
  line-height: 1.6;
}
.projects__err {
  padding: 4px 12px 8px;
  font-size: 12px;
  color: #e0a0a0;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
