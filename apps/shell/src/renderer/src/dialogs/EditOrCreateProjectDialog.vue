<script lang="ts">
// 对话框 SFC 必须自包含（实测）：任何跨模块导入的类型出现在 useDialogContext/defineExpose 的
// 泛型里，都会使 volar 的 props/expose 推导退化（props 槽被 DialogExposed<T> 的值顶替）。
// 因此这里用文件内局部类型并导出，与 useProjects 的载荷类型保持同构（gateway ProjectCreateBody
// 判别 union / PATCH 语义），由提交内的调用方结构化消费。
export type ProjectMetaView = {
  id: string
  name: string
  description: string | null
  path: string
  createdAt: string
}

export type ProjectDialogResult =
  | { op: 'create'; project: ProjectMetaView }
  | { op: 'edit'; project: ProjectMetaView }

export type ProjectDialogProps = {
  /** 编辑模式（提供即编辑：仅 name/description 可改，path 恒不可改） */
  project?: { name: string; description: string | null; path: string }
}
</script>

<script setup lang="ts">
// 新建/编辑项目对话框（真实功能）：
// - 三模式创建（segmented）：空项目 / 模板·minimal-2d / 登记已有 Godot 项目目录
// - 目录选择走 Electron 主进程 showOpenDialog（openDirectory+createDirectory），必须显式选择
// - 登记模式：目录预检（project.godot / godot-ai 插件探测）；缺插件需用户显式确认注入（零侵入为默认）
// - 创建链可达数分钟（import + 冒烟）：pending 态禁交互，错误按码内联展示
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { FolderOpen, LoaderCircle } from 'lucide-vue-next'
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'
import { callShell, ShellError } from '@/lib/shell'

const props = defineProps<ProjectDialogProps>()

const { resolve, reject } = useDialogContext<ProjectDialogResult>()

type CreateMode = 'empty' | 'template' | 'register'
const MODE_LABELS: ReadonlyArray<{ id: CreateMode; label: string }> = [
  { id: 'empty', label: '空项目' },
  { id: 'template', label: '模板 · minimal-2d' },
  { id: 'register', label: '登记已有项目' }
]

const isEdit = computed(() => props.project !== undefined)
const mode = ref<CreateMode>('empty')
const name = ref(props.project?.name ?? '')
const description = ref(props.project?.description ?? '')
const dir = ref('')

/* 创建目录记忆（仅创建链路；编辑模式路径不可改）：上次创建路径的父目录存 localStorage，
   下次创建的选框从这起步；首次（无记忆）由 main 侧回落到用户文档目录。 */
const LAST_CREATE_PARENT_KEY = 'anfogame.lastCreateDirParent'

function lastCreateParent(): string | undefined {
  const saved = localStorage.getItem(LAST_CREATE_PARENT_KEY)
  return saved !== null && saved !== '' ? saved : undefined
}

/** 绝对路径的父目录（识别 \\ 与 /）；无分隔符等退化输入返回 null（不记忆）。 */
function parentDirOf(p: string): string | null {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return i > 0 ? p.slice(0, i) : null
}

function rememberCreateParent(projectPath: string): void {
  const parent = parentDirOf(projectPath)
  if (parent !== null) localStorage.setItem(LAST_CREATE_PARENT_KEY, parent)
}

const nameTouched = ref(Boolean(props.project))
const picking = ref(false)
const submitting = ref(false)
const prechecking = ref(false)
/** 登记预检：null = 未预检；hasPlugin/hasPortPatch 缺失时需用户勾选安装（零侵入为默认）。 */
const precheck = ref<{ valid: boolean; hasProjectGodot: boolean; hasPlugin: boolean; hasPortPatch: boolean } | null>(null)
const injectPlugin = ref(false)
const submitError = ref<string | null>(null)

const valid = computed(() => {
  if (isEdit.value) return name.value.trim() !== ''
  return name.value.trim() !== '' && dir.value.trim() !== ''
})

function onNameInput(): void {
  nameTouched.value = true
}

async function pickDir(): Promise<void> {
  picking.value = true
  try {
    const env = await window.shell.dialogPickDirectory(
      isEdit.value ? '选择项目目录' : '选择目标目录（可新建空文件夹）',
      lastCreateParent()
    )
    if (env.c !== 0) throw new Error(`${env.c}: ${env.message}`)
    const picked = env.data
    if (picked === null) return
    dir.value = picked
    if (!nameTouched.value && name.value.trim() === '') {
      const segs = picked.split(/[\\/]/).filter((s) => s !== '')
      const base = segs[segs.length - 1]
      if (base !== undefined && base !== '') name.value = base
    }
    if (mode.value === 'register') void runPrecheck()
  } catch (e) {
    submitError.value = e instanceof Error ? e.message : String(e)
  } finally {
    picking.value = false
  }
}

async function runPrecheck(): Promise<void> {
  const target = dir.value.trim()
  if (target === '') return
  prechecking.value = true
  precheck.value = null
  injectPlugin.value = false
  try {
    const env = await window.shell.projectPrecheck(target)
    if (env.c !== 0) throw new Error(`${env.c}: ${env.message}`)
    precheck.value = env.data
    // 缺 project.godot：提交前显式阻断（fail-fast 前置，避免把无效目录递给 gateway）
    if (!env.data.hasProjectGodot) {
      submitError.value = env.data.valid
        ? null
        : '目标目录缺 project.godot（登记要求是 Godot 项目根目录）'
    }
  } catch (e) {
    precheck.value = { valid: false, hasProjectGodot: false, hasPlugin: false, hasPortPatch: false }
    submitError.value = e instanceof Error ? e.message : String(e)
  } finally {
    prechecking.value = false
  }
}

function onModeChange(next: CreateMode): void {
  mode.value = next
  submitError.value = null
  precheck.value = null
  injectPlugin.value = false
  if (next === 'register' && dir.value.trim() !== '') void runPrecheck()
}

function trimmedDescription(): string | undefined {
  const t = description.value.trim()
  return t === '' ? undefined : t
}

async function submit(): Promise<void> {
  if (!valid.value || submitting.value) return
  submitError.value = null
  // 登记模式最终预检（目录可能已变化）
  if (mode.value === 'register' && !isEdit.value) {
    await runPrecheck()
    const p = precheck.value
    if (p === null || !p.hasProjectGodot) {
      submitError.value = submitError.value ?? '目标目录缺 project.godot（登记要求是 Godot 项目根目录）'
      return
    }
  }
  // 落盘在本对话框内执行（创建链可达数分钟）：pending 态保持打开，成功才 resolve，失败留在原处显示错误
  submitting.value = true
  try {
    if (props.project !== undefined) {
      const desc = description.value.trim()
      const meta = await callShell(
        window.shell.projectUpdate({
          path: props.project.path,
          name: name.value.trim(),
          description: desc === '' ? null : desc
        })
      )
      resolve({ op: 'edit', project: meta })
      return
    }
    const payload: Parameters<typeof window.shell.projectCreate>[0] =
      mode.value === 'register'
        ? {
            mode: 'register',
            name: name.value.trim(),
            ...(trimmedDescription() === undefined ? {} : { description: trimmedDescription() }),
            dir: dir.value.trim(),
            injectPlugin: injectPlugin.value
          }
        : mode.value === 'template'
          ? {
              mode: 'template',
              name: name.value.trim(),
              ...(trimmedDescription() === undefined ? {} : { description: trimmedDescription() }),
              dir: dir.value.trim(),
              template: 'minimal-2d'
            }
          : {
              mode: 'empty',
              name: name.value.trim(),
              ...(trimmedDescription() === undefined ? {} : { description: trimmedDescription() }),
              dir: dir.value.trim()
            }
    const outcome = await callShell(window.shell.projectCreate(payload))
    rememberCreateParent(outcome.project.path)
    resolve({ op: 'create', project: outcome.project })
  } catch (e) {
    submitError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
    submitting.value = false
    return
  }
  submitting.value = false
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !submitting.value) reject('dismiss')
}

onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

defineExpose<DialogExposed<ProjectDialogResult>>(createDialogExpose<ProjectDialogResult>())
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    @click.self="!submitting && reject('dismiss')"
  >
    <div class="w-full max-w-md rounded-md border border-border bg-card p-5 shadow-2xl">
      <h2 class="text-sm font-semibold tracking-wider text-card-foreground">
        {{ isEdit ? '编辑项目' : '新建项目' }}
      </h2>

      <!-- 模式 segmented（仅新建） -->
      <div v-if="!isEdit" class="mt-3 flex gap-0.5 rounded-sm border border-border p-0.5">
        <button
          v-for="m in MODE_LABELS"
          :key="m.id"
          class="flex-1 rounded-sm px-2 py-1.5 text-[11px] transition-colors"
          :class="mode === m.id ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50'"
          :disabled="submitting"
          @click="onModeChange(m.id)"
        >
          {{ m.label }}
        </button>
      </div>

      <div class="mt-4 flex flex-col gap-3">
        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted-foreground">名称</span>
          <input
            v-model="name"
            class="h-8 rounded-sm border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
            placeholder="项目显示名"
            :disabled="submitting"
            @input="onNameInput"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted-foreground">描述（可选）</span>
          <input
            v-model="description"
            class="h-8 rounded-sm border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
            placeholder="一句话描述"
            :disabled="submitting"
          />
        </label>

        <!-- 目录：创建模式必选（显式选择）；编辑模式只读展示（path 恒不可改） -->
        <label v-if="!isEdit" class="flex flex-col gap-1">
          <span class="text-[11px] text-muted-foreground">
            {{ mode === 'register' ? '已有项目目录' : '目标目录（可新建空文件夹）' }}
          </span>
          <div class="flex gap-1.5">
            <input
              v-model="dir"
              class="h-8 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
              placeholder="D:\\workspace\\my-game"
              :disabled="submitting"
              @change="mode === 'register' ? runPrecheck() : undefined"
            />
            <button
              class="inline-flex h-8 flex-none items-center gap-1 rounded-sm border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              :disabled="submitting || picking"
              @click="pickDir"
            >
              <FolderOpen class="size-3.5" />
              选择…
            </button>
          </div>
        </label>
        <div v-else class="flex flex-col gap-1">
          <span class="text-[11px] text-muted-foreground">路径（不可修改）</span>
          <p class="path-tail rounded-sm border border-border bg-background px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
            {{ props.project?.path }}
          </p>
        </div>

        <!-- 登记预检与注入确认（零侵入为默认；缺插件需显式勾选） -->
        <div v-if="!isEdit && mode === 'register' && dir.trim() !== ''" class="rounded-sm border border-border/70 bg-muted/30 px-2 py-2">
          <p v-if="prechecking" class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />
            预检目录…
          </p>
          <template v-else-if="precheck !== null">
            <p class="text-[11px] leading-4" :class="precheck.hasProjectGodot ? 'text-muted-foreground' : 'text-destructive'">
              {{ precheck.hasProjectGodot ? '已找到 project.godot（Godot 项目根目录）' : '缺 project.godot（不是 Godot 项目根目录）' }}
            </p>
            <p class="mt-1 text-[11px] leading-4 text-muted-foreground">
              {{
                precheck.hasPlugin
                  ? precheck.hasPortPatch
                    ? '已含 godot-ai 配套（插件 + 端口补丁），登记零改动。'
                    : '已含 godot-ai 插件但缺端口补丁（多项目并行前提），勾选安装即补写一个文件。'
                  : '未检测到 godot-ai 插件（不安装则 editor_* 工具不可用，试玩/测试不受影响，也不支持多项目并行）。'
              }}
            </p>
            <label
              v-if="!precheck.hasPlugin || !precheck.hasPortPatch"
              class="mt-1.5 flex cursor-pointer items-start gap-1.5 text-[11px] leading-4 text-foreground"
            >
              <input v-model="injectPlugin" type="checkbox" class="mt-0.5 size-3 accent-primary" :disabled="submitting" />
              <span>
                安装/修复 godot-ai 配套（
                {{ precheck.hasPlugin ? '补写端口补丁一个文件' : '复制插件到 addons/ + 补写 project.godot 插件启用行与端口补丁，并执行一次 headless import' }}
                ）
              </span>
            </label>
          </template>
        </div>

        <p
          v-if="submitError !== null"
          class="rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive"
        >
          {{ submitError }}
        </p>
      </div>

      <div class="mt-5 flex justify-end gap-2">
        <button
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm border border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          :disabled="submitting"
          @click="reject('dismiss')"
        >
          取消
        </button>
        <button
          class="inline-flex h-8 min-w-20 items-center justify-center gap-1.5 rounded-sm px-3 text-xs font-medium transition-colors bg-primary text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="!valid || submitting"
          @click="submit"
        >
          <LoaderCircle v-if="submitting" class="size-3.5 animate-spin motion-reduce:animate-none" />
          {{ submitting ? '提交中…' : isEdit ? '保存' : mode === 'template' ? '从模板创建' : mode === 'register' ? '登记' : '创建' }}
        </button>
      </div>
    </div>
  </div>
</template>
