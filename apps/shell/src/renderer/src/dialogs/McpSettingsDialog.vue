<script lang="ts">
// 对话框 SFC 自包含约束（见 EditOrCreateProjectDialog 头注）：useDialogContext/defineExpose
// 泛型只用本地原始类型（boolean），shared/ipc 的视图类型只进响应式状态，不进泛型。
</script>

<script setup lang="ts">
// MCP 与技能设置对话框（workspace 侧栏入口）：
// - 有效面：合并配置 × 连接状态（chat:mcp-servers；打开/保存后触发单飞连接收敛，展示错误）
// - 配置编辑：项目/全局两层增删改（chat:mcp-config:get / chat:mcp-server:save / chat:mcp-server:delete）；
//   保存/删除由 main 校验 + 原子写回 + 重建 agent；run 进行中被 E_CHAT_RUNNING 拒绝（内联展示）
// - 技能只读列表（chat:skills；来源 项目 > ~/.anfogame/skills > ~/.agents/skills）
// - 重载：chat:agent-reload（手工改配置文件后的生效入口）
// 体量注（>600 行放行）：三区共享 layer/entries/editing 状态且对话框插件要求 SFC 自包含
// （隔离 createApp + volar 推导约束），拆子组件会引入跨实例状态传递反而更脆，整体单文件维护。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { LoaderCircle, Plus, RotateCw, Trash2 } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import {
  useDialogContext,
  createDialogExpose,
  type DialogExposed
} from '@anfo/vite-dialogs-plugin/runtime'
import { callShell, ShellError } from '@/lib/shell'
import type { McpConfigLayer, McpServerEntryDto, McpServerView, SkillView } from '../../../shared/ipc'

const { resolve, reject } = useDialogContext<boolean>()

type TransportType = 'stdio' | 'sse' | 'streamableHttp'
const TYPE_LABELS: Record<TransportType, string> = { stdio: 'stdio 进程', sse: 'SSE', streamableHttp: 'HTTP' }
const SOURCE_LABELS: Record<McpServerView['source'], string> = { project: '项目', global: '全局' }
const SKILL_SOURCE_LABELS: Record<SkillView['source'], string> = { project: '项目', anfogame: '全局', agents: '通用' }

const STATUS_META: Record<McpServerView['status'], { label: string; dot: string }> = {
  connected: { label: '已连接', dot: 'bg-emerald-500' },
  connecting: { label: '连接中', dot: 'bg-yellow-500' },
  disconnected: { label: '未连接', dot: 'bg-muted-foreground/40' },
  error: { label: '错误', dot: 'bg-destructive' }
}

/* ----------------------------- 数据装载 ----------------------------- */

const serverViews = ref<McpServerView[]>([])
const skills = ref<SkillView[]>([])
const loading = ref(true)
const loadError = ref<string | null>(null)

async function refreshEffective(): Promise<void> {
  const [views, list] = await Promise.all([
    callShell(window.shell.chatMcpServers()),
    callShell(window.shell.chatSkills())
  ])
  serverViews.value = views
  skills.value = list
}

async function refreshAll(): Promise<void> {
  loadError.value = null
  loading.value = true
  try {
    await refreshEffective()
    await refreshLayer()
  } catch (e) {
    loadError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    loading.value = false
  }
}

/* ----------------------------- 配置编辑（两层） ----------------------------- */

const layer = ref<McpConfigLayer>('project')
const entries = ref<Record<string, McpServerEntryDto>>({})
const entriesLoading = ref(false)

async function refreshLayer(): Promise<void> {
  entriesLoading.value = true
  try {
    entries.value = (await callShell(window.shell.chatMcpConfigGet(layer.value))).servers
  } finally {
    entriesLoading.value = false
  }
}

function onLayerChange(next: McpConfigLayer): void {
  layer.value = next
  exitEdit()
  void refreshLayer().catch((e) => {
    submitError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  })
}

/** 编辑表单（多行文本形态：args/env/headers 逐行、timeout 字符串留空 = 未设）。 */
interface EntryForm {
  name: string
  type: TransportType
  command: string
  argsText: string
  cwd: string
  envText: string
  url: string
  headersText: string
  timeout: string
  disabled: boolean
}

const editing = ref<{ isNew: boolean; form: EntryForm } | null>(null)
const submitting = ref(false)
const submitError = ref<string | null>(null)

function emptyForm(): EntryForm {
  return {
    name: '',
    type: 'stdio',
    command: '',
    argsText: '',
    cwd: '',
    envText: '',
    url: '',
    headersText: '',
    timeout: '',
    disabled: false
  }
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

function parsePairs(text: string, sep: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of lines(text)) {
    const i = line.indexOf(sep)
    if (i <= 0) continue
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

function pairsText(record: Record<string, string> | undefined, sep: '=' | ':'): string {
  if (record === undefined) return ''
  return Object.entries(record)
    .map(([k, v]) => `${k}${sep} ${v}`)
    .join('\n')
}

function formOf(name: string, entry: McpServerEntryDto): EntryForm {
  const timeout = 'timeout' in entry && typeof entry.timeout === 'number' ? String(entry.timeout) : ''
  const disabled = 'disabled' in entry && entry.disabled === true
  if (entry.type === 'stdio') {
    return {
      name,
      type: 'stdio',
      command: entry.command,
      argsText: (entry.args ?? []).join('\n'),
      cwd: entry.cwd ?? '',
      envText: pairsText(entry.env, '='),
      url: '',
      headersText: '',
      timeout,
      disabled
    }
  }
  return {
    name,
    type: entry.type,
    command: '',
    argsText: '',
    cwd: '',
    envText: '',
    url: entry.url,
    headersText: pairsText(entry.headers, ':'),
    timeout,
    disabled
  }
}

/** 表单 → 条目；客户端前置校验（main 侧 SDK 校验仍是 SSOT，这里挡住明显缺项）。 */
function entryOf(form: EntryForm): { entry: McpServerEntryDto } | { error: string } {
  const timeoutTrimmed = form.timeout.trim()
  if (timeoutTrimmed !== '' && (!/^\d+$/.test(timeoutTrimmed) || Number(timeoutTrimmed) <= 0)) {
    return { error: '超时秒数必须为正整数' }
  }
  const timeout = timeoutTrimmed === '' ? undefined : Number(timeoutTrimmed)
  if (form.type === 'stdio') {
    if (form.command.trim() === '') return { error: 'stdio 必须填写启动命令' }
    return {
      entry: {
        type: 'stdio',
        command: form.command.trim(),
        ...(lines(form.argsText).length > 0 ? { args: lines(form.argsText) } : {}),
        ...(form.cwd.trim() !== '' ? { cwd: form.cwd.trim() } : {}),
        ...(Object.keys(parsePairs(form.envText, '=')).length > 0 ? { env: parsePairs(form.envText, '=') } : {}),
        ...(form.disabled ? { disabled: true } : {}),
        ...(timeout !== undefined ? { timeout } : {})
      }
    }
  }
  if (form.url.trim() === '') return { error: '远程服务器必须填写 URL' }
  return {
    entry: {
      type: form.type,
      url: form.url.trim(),
      ...(Object.keys(parsePairs(form.headersText, ':')).length > 0 ? { headers: parsePairs(form.headersText, ':') } : {}),
      ...(form.disabled ? { disabled: true } : {}),
      ...(timeout !== undefined ? { timeout } : {})
    }
  }
}

function openNew(): void {
  submitError.value = null
  editing.value = { isNew: true, form: emptyForm() }
}

function openEdit(name: string): void {
  submitError.value = null
  const entry = entries.value[name]
  if (entry === undefined) return
  editing.value = { isNew: false, form: formOf(name, entry) }
}

function exitEdit(): void {
  editing.value = null
  submitError.value = null
}

async function save(): Promise<void> {
  const current = editing.value
  if (current === null || submitting.value) return
  const name = current.form.name.trim()
  if (name === '') {
    submitError.value = 'server 名称不能为空（仅限字母/数字/._-，不含 __）'
    return
  }
  const built = entryOf(current.form)
  if ('error' in built) {
    submitError.value = built.error
    return
  }
  submitting.value = true
  submitError.value = null
  try {
    await callShell(window.shell.chatMcpServerSave(layer.value, name, built.entry))
    exitEdit()
    await refreshLayer()
    await refreshEffective()
  } catch (e) {
    submitError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    submitting.value = false
  }
}

async function remove(name: string): Promise<void> {
  const confirmed = await dialogs.ConfirmDialog({
    title: '删除 MCP server',
    message: `将从${layer.value === 'project' ? '项目' : '全局'}配置删除「${name}」并重建 agent（写入配置文件）。`,
    confirmLabel: '删除',
    danger: true
  })
  if (!(confirmed.type === 'resolve' && 'value' in confirmed && confirmed.value === true)) return
  submitError.value = null
  try {
    await callShell(window.shell.chatMcpServerDelete(layer.value, name))
    if (editing.value !== null && editing.value.form.name === name) exitEdit()
    await refreshLayer()
    await refreshEffective()
  } catch (e) {
    submitError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  }
}

/* ----------------------------- 重载与关闭 ----------------------------- */

const reloading = ref(false)
const reloadError = ref<string | null>(null)

async function reloadAgent(): Promise<void> {
  reloading.value = true
  reloadError.value = null
  try {
    await callShell(window.shell.chatAgentReload())
    await refreshEffective()
  } catch (e) {
    reloadError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    reloading.value = false
  }
}

const busy = computed(() => submitting.value || reloading.value || loading.value)

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !busy.value) reject('dismiss')
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  void refreshAll()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))

defineExpose<DialogExposed<boolean>>(createDialogExpose<boolean>())
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    @click.self="!busy && reject('dismiss')"
  >
    <div class="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-md border border-border bg-card shadow-2xl">
      <div class="flex flex-none items-center justify-between px-5 pb-1 pt-4">
        <h2 class="text-sm font-semibold tracking-wider text-card-foreground">MCP 与技能</h2>
        <button
          class="inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="reloading"
          title="重建 agent 使配置文件手工改动生效"
          @click="reloadAgent"
        >
          <RotateCw class="size-3" :class="reloading ? 'animate-spin motion-reduce:animate-none' : ''" />
          重载配置
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
        <p v-if="loadError !== null" class="mt-2 rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive">
          {{ loadError }}
        </p>

        <!-- 有效面（合并配置 × 连接状态） -->
        <section class="mt-3">
          <h3 class="text-[11px] font-medium text-muted-foreground">生效中的服务器（项目覆盖全局同名）</h3>
          <p v-if="loading" class="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />
            连接探测中…
          </p>
          <ul v-else-if="serverViews.length > 0" class="mt-1 flex flex-col">
            <li
              v-for="view in serverViews"
              :key="`${view.source}:${view.name}`"
              class="flex items-center gap-2 border-b border-border/50 py-1.5 last:border-b-0"
            >
              <span class="size-1.5 flex-none rounded-full" :class="STATUS_META[view.status].dot" aria-hidden="true" />
              <span class="truncate font-mono text-[11px] text-foreground">{{ view.name }}</span>
              <span class="flex-none rounded-sm bg-muted px-1 text-[10px] leading-4 text-muted-foreground">
                {{ SOURCE_LABELS[view.source] }}
              </span>
              <span class="flex-none text-[10px] text-muted-foreground">{{ view.transportType }}</span>
              <span v-if="view.disabled" class="flex-none text-[10px] text-muted-foreground">已停用</span>
              <span class="ml-auto flex-none text-[10px] text-muted-foreground">
                <template v-if="view.status === 'connected'">{{ view.toolCount }} 个工具</template>
                <template v-else>{{ STATUS_META[view.status].label }}</template>
              </span>
              <p
                v-if="view.lastError !== null"
                class="w-full truncate text-[10px] text-destructive"
                :title="view.lastError"
              >
                {{ view.lastError }}
              </p>
            </li>
          </ul>
          <p v-else class="mt-1 text-[11px] text-muted-foreground">
            未配置任何 MCP server（配置存放于 &lt;项目&gt;/.anfogame/mcp.json 与 ~/.anfogame/mcp.json）。
          </p>
        </section>

        <!-- 配置编辑（两层） -->
        <section class="mt-5">
          <div class="flex items-center justify-between">
            <h3 class="text-[11px] font-medium text-muted-foreground">配置编辑</h3>
            <button
              class="inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              :disabled="editing !== null"
              @click="openNew"
            >
              <Plus class="size-3" />
              新增
            </button>
          </div>

          <div class="mt-1 flex gap-0.5 rounded-sm border border-border p-0.5">
            <button
              v-for="l in (['project', 'global'] as const)"
              :key="l"
              class="flex-1 rounded-sm px-2 py-1 text-[11px] transition-colors"
              :class="layer === l ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50'"
              @click="onLayerChange(l)"
            >
              {{ l === 'project' ? '本项目（.anfogame/mcp.json）' : '全局（~/.anfogame/mcp.json）' }}
            </button>
          </div>

          <p v-if="entriesLoading" class="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <LoaderCircle class="size-3 animate-spin motion-reduce:animate-none" />
            读取配置…
          </p>
          <template v-else-if="editing === null">
            <ul v-if="Object.keys(entries).length > 0" class="mt-1 flex flex-col">
              <li
                v-for="(entry, name) in entries"
                :key="name"
                class="flex items-center gap-2 border-b border-border/50 py-1.5 last:border-b-0"
              >
                <span class="truncate font-mono text-[11px] text-foreground">{{ name }}</span>
                <span class="flex-none text-[10px] text-muted-foreground">{{ TYPE_LABELS[entry.type] }}</span>
                <span v-if="entry.disabled === true" class="flex-none text-[10px] text-muted-foreground">已停用</span>
                <div class="ml-auto flex flex-none gap-0.5">
                  <button
                    class="inline-flex h-6 items-center rounded-sm px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    @click="openEdit(String(name))"
                  >
                    编辑
                  </button>
                  <button
                    class="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    :aria-label="`删除 ${String(name)}`"
                    title="删除"
                    @click="remove(String(name))"
                  >
                    <Trash2 class="size-3" />
                  </button>
                </div>
              </li>
            </ul>
            <p v-else class="mt-1 text-[11px] text-muted-foreground">该层暂无配置。</p>
          </template>

          <!-- 编辑表单（新增/编辑共用） -->
          <div v-else class="mt-2 flex flex-col gap-2.5 rounded-sm border border-border bg-muted/30 p-3">
            <div class="flex gap-2">
              <label class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">
                  名称（{{ editing.isNew ? '仅限字母/数字/._-，不含 __' : '不可修改' }}）
                </span>
                <input
                  v-model="editing.form.name"
                  class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="context7"
                  :disabled="submitting || !editing.isNew"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">类型</span>
                <select
                  v-model="editing.form.type"
                  class="h-8 rounded-sm border border-border bg-background px-1 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  :disabled="submitting"
                >
                  <option value="stdio">stdio 进程</option>
                  <option value="sse">SSE</option>
                  <option value="streamableHttp">HTTP (streamable)</option>
                </select>
              </label>
            </div>

            <template v-if="editing.form.type === 'stdio'">
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">启动命令</span>
                <input
                  v-model="editing.form.command"
                  class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="npx -y @modelcontextprotocol/server-filesystem D:\\path"
                  :disabled="submitting"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">参数（每行一个）</span>
                <textarea
                  v-model="editing.form.argsText"
                  rows="2"
                  class="rounded-sm border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  :disabled="submitting"
                />
              </label>
              <div class="flex gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="text-[11px] text-muted-foreground">工作目录（可选）</span>
                  <input
                    v-model="editing.form.cwd"
                    class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    :disabled="submitting"
                  />
                </label>
                <label class="flex w-28 flex-none flex-col gap-1">
                  <span class="text-[11px] text-muted-foreground">超时秒（可选）</span>
                  <input
                    v-model="editing.form.timeout"
                    class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    placeholder="60"
                    :disabled="submitting"
                  />
                </label>
              </div>
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">环境变量（每行 KEY=VALUE）</span>
                <textarea
                  v-model="editing.form.envText"
                  rows="2"
                  class="rounded-sm border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  :disabled="submitting"
                />
              </label>
            </template>
            <template v-else>
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">URL</span>
                <input
                  v-model="editing.form.url"
                  class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="https://example.com/mcp"
                  :disabled="submitting"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">请求头（每行 KEY: VALUE；可携带鉴权 token）</span>
                <textarea
                  v-model="editing.form.headersText"
                  rows="2"
                  class="rounded-sm border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  :disabled="submitting"
                />
              </label>
              <label class="flex w-28 flex-col gap-1">
                <span class="text-[11px] text-muted-foreground">超时秒（可选）</span>
                <input
                  v-model="editing.form.timeout"
                  class="h-8 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="60"
                  :disabled="submitting"
                />
              </label>
            </template>

            <label class="flex cursor-pointer items-center gap-1.5 text-[11px] text-foreground">
              <input v-model="editing.form.disabled" type="checkbox" class="size-3 accent-primary" :disabled="submitting" />
              停用（保留配置但不连接）
            </label>

            <p
              v-if="submitError !== null"
              class="rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive"
            >
              {{ submitError }}
            </p>

            <div class="flex justify-end gap-2">
              <button
                class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm border border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                :disabled="submitting"
                @click="exitEdit"
              >
                取消
              </button>
              <button
                class="inline-flex h-8 min-w-20 items-center justify-center gap-1.5 rounded-sm bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="submitting"
                @click="save"
              >
                <LoaderCircle v-if="submitting" class="size-3.5 animate-spin motion-reduce:animate-none" />
                保存
              </button>
            </div>
          </div>
        </section>

        <!-- 技能（只读） -->
        <section class="mt-5">
          <h3 class="text-[11px] font-medium text-muted-foreground">
            技能（SKILL.md；来源优先级 项目 &gt; ~/.anfogame/skills &gt; ~/.agents/skills）
          </h3>
          <ul v-if="skills.length > 0" class="mt-1 flex flex-col">
            <li
              v-for="skill in skills"
              :key="`${skill.source}:${skill.name}`"
              class="flex items-baseline gap-2 border-b border-border/50 py-1.5 last:border-b-0"
            >
              <span class="flex-none font-mono text-[11px] text-foreground">{{ skill.name }}</span>
              <span class="flex-none rounded-sm bg-muted px-1 text-[10px] leading-4 text-muted-foreground">
                {{ SKILL_SOURCE_LABELS[skill.source] }}
              </span>
              <span class="truncate text-[11px] text-muted-foreground" :title="skill.description">
                {{ skill.description }}
              </span>
            </li>
          </ul>
          <p v-else class="mt-1 text-[11px] text-muted-foreground">
            未发现技能。在上述目录放置 &lt;name&gt;/SKILL.md（frontmatter 含 name + description）即对 agent 生效。
          </p>
        </section>

        <p v-if="reloadError !== null" class="mt-3 rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] leading-4 text-destructive">
          {{ reloadError }}
        </p>
      </div>

      <div class="flex flex-none justify-end px-5 pb-4">
        <button
          class="inline-flex h-8 min-w-20 items-center justify-center rounded-sm border border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          :disabled="busy"
          @click="resolve(true)"
        >
          关闭
        </button>
      </div>
    </div>
  </div>
</template>
