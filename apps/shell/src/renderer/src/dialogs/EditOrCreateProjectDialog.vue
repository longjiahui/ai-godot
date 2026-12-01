<script lang="ts">
// 对话框 SFC 必须自包含（实测）：任何跨模块导入的类型出现在 useDialogContext/defineExpose 的
// 泛型里，都会使 volar 的 props/expose 推导退化（props 槽被 DialogExposed<T> 的值顶替）。
// 因此这里用文件内局部类型并导出，与 useProjects.ProjectDraft 保持同形，由
// dialogs/dialog-contract.ts 编译期 AssertEqual 锁定同步。
export type ProjectDraft = {
  name: string
  description?: string
  path: string
}
</script>

<script setup lang="ts">
// 新建/编辑项目对话框：typed resolve 返回 ProjectDraft；Esc / 点空白处 = reject('dismiss')。
// 路径选择：webkitdirectory 只能取到文件夹名（网页安全模型无绝对路径），
// 真实实现将改走 Electron 主进程 dialog.showOpenDialog({ properties: ['openDirectory'] })。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { FolderOpen } from 'lucide-vue-next'
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'

// props 同理内联基本类型字面量，与 useProjects.Project 保持同形（dialog-contract.ts 锁定）。
const props = defineProps<{
  project?: { id: string; name: string; description?: string; path: string }
}>()

const { resolve, reject } = useDialogContext<ProjectDraft>()

const name = ref(props.project?.name ?? '')
const description = ref(props.project?.description ?? '')
const path = ref(props.project?.path ?? '')
const nameTouched = ref(Boolean(props.project))

const valid = computed(() => name.value.trim() !== '' && path.value.trim() !== '')

function submit(): void {
  if (!valid.value) return
  const trimmedDescription = description.value.trim()
  resolve({
    name: name.value.trim(),
    path: path.value.trim(),
    ...(trimmedDescription === '' ? {} : { description: trimmedDescription })
  })
}

const folderInput = ref<HTMLInputElement | null>(null)

function pickFolder(): void {
  folderInput.value?.click()
}

function onFolderChange(event: Event): void {
  const input = event.target instanceof HTMLInputElement ? event.target : null
  const relative = input?.files?.[0]?.webkitRelativePath ?? ''
  const folder = relative.split('/')[0] ?? ''
  if (folder !== '') {
    path.value = folder
    // 名称未被手动改过时，用文件夹名作为建议名
    if (!nameTouched.value) name.value = folder
  }
  if (input) input.value = ''
}

function onNameInput(): void {
  nameTouched.value = true
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') reject('dismiss')
}

onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

defineExpose<DialogExposed<ProjectDraft>>(createDialogExpose<ProjectDraft>())
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    @click.self="reject('dismiss')"
  >
    <form
      class="dialog-panel w-full max-w-md rounded-md border border-border bg-card p-5 shadow-2xl"
      @submit.prevent="submit"
    >
      <h2 class="text-sm font-semibold tracking-wider text-card-foreground">
        {{ project ? '编辑项目' : '新建项目' }}
      </h2>

      <div class="mt-4">
        <label for="project-name" class="mb-1 block text-[11px] text-muted-foreground">名称</label>
        <input
          id="project-name"
          v-model="name"
          class="h-8 w-full rounded-sm border border-input bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none"
          placeholder="my-game"
          @input="onNameInput"
        />
      </div>

      <div class="mt-3">
        <label for="project-description" class="mb-1 block text-[11px] text-muted-foreground">
          描述（可选）
        </label>
        <textarea
          id="project-description"
          v-model="description"
          rows="2"
          class="w-full resize-none rounded-sm border border-input bg-background px-2.5 py-1.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none"
          placeholder="一句话说明这个项目要做什么"
        />
      </div>

      <div class="mt-3">
        <label for="project-path" class="mb-1 block text-[11px] text-muted-foreground">路径</label>
        <div class="flex gap-2">
          <input
            id="project-path"
            v-model="path"
            class="h-8 min-w-0 flex-1 rounded-sm border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none"
            placeholder="C:\games\my-game"
          />
          <button
            type="button"
            class="inline-flex h-8 flex-none items-center gap-1.5 rounded-sm border border-border px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            @click="pickFolder"
          >
            <FolderOpen class="size-3.5" />
            选择文件夹
          </button>
          <input ref="folderInput" type="file" webkitdirectory class="hidden" @change="onFolderChange" />
        </div>
        <p class="mt-1.5 text-[10px] leading-4 text-muted-foreground/70">
          原型提示：网页层只能取到文件夹名，拿不到绝对路径；真实实现将走 Electron 原生目录对话框。
        </p>
      </div>

      <div class="mt-5 flex justify-end gap-2">
        <button
          type="button"
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          @click="reject('dismiss')"
        >
          取消
        </button>
        <button
          type="submit"
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
          :disabled="!valid"
          :title="valid ? undefined : '名称与路径必填'"
        >
          保存
        </button>
      </div>
    </form>
  </div>
</template>
