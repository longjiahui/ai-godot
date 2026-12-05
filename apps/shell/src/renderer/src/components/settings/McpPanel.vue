<script setup lang="ts">
/**
 * 设置 → MCP 面板（原 McpSettingsDialog 迁移，shadcn-vue 控件化，机制不变）：
 * - 有效面：合并配置 × 连接状态（chat:mcp-servers；打开/保存后触发单飞连接收敛，展示错误）
 * - 配置编辑：项目/全局两层增删改（chat:mcp-config:get / chat:mcp-server:save / chat:mcp-server:delete）；
 *   保存/删除由 main 校验 + 原子写盘 + 替换 MCP 控制器（运行中放行，旧控制器延迟销毁，下一 run 生效）
 * - 重载：chat:agent-reload（手工改配置文件后的生效入口），按钮在本面板头
 */
import { onMounted, ref } from 'vue'
import { LoaderCircle, Plus, RotateCw, Trash2 } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { callShell, ShellError } from '@/lib/shell'
import { Input } from '@/components/anfo'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { McpConfigLayer, McpServerEntryDto, McpServerView } from '../../../../shared/ipc'

type TransportType = 'stdio' | 'sse' | 'streamableHttp'
const TYPE_LABELS: Record<TransportType, string> = { stdio: 'stdio 进程', sse: 'SSE', streamableHttp: 'HTTP' }
const SOURCE_LABELS: Record<McpServerView['source'], string> = { project: '项目', global: '全局' }

const STATUS_META: Record<McpServerView['status'], { label: string; dot: string }> = {
  connected: { label: '已连接', dot: 'bg-emerald-500' },
  connecting: { label: '连接中', dot: 'bg-yellow-500' },
  disconnected: { label: '未连接', dot: 'bg-muted-foreground/40' },
  error: { label: '错误', dot: 'bg-destructive' }
}

/* ----------------------------- 数据装载 ----------------------------- */

const serverViews = ref<McpServerView[]>([])
const loading = ref(true)
const loadError = ref<string | null>(null)

async function refreshEffective(): Promise<void> {
  serverViews.value = await callShell(window.shell.chatMcpServers())
  loading.value = false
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

function onLayerChange(next: unknown): void {
  layer.value = next as McpConfigLayer
  exitEdit()
  void refreshLayer().catch((e: unknown) => {
    submitError.value = errText(e)
  })
}

function onTransportTypeChange(next: unknown): void {
  if (editing.value === null) return
  editing.value.form.type = next as TransportType
}

function onDisabledChange(v: unknown): void {
  if (editing.value !== null) editing.value.form.disabled = v === true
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

function errText(e: unknown): string {
  return e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
}

function emptyForm(): EntryForm {
  return { name: '', type: 'stdio', command: '', argsText: '', cwd: '', envText: '', url: '', headersText: '', timeout: '', disabled: false }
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
    submitError.value = errText(e)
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
    submitError.value = errText(e)
  }
}

/* ----------------------------- 重载 ----------------------------- */

const reloading = ref(false)
const reloadError = ref<string | null>(null)

async function reloadAgent(): Promise<void> {
  reloading.value = true
  loading.value = true
  reloadError.value = null
  try {
    await callShell(window.shell.chatAgentReload())
    await refreshEffective()
  } catch (e) {
    reloadError.value = errText(e)
    loading.value = false
  } finally {
    reloading.value = false
  }
}

onMounted(() => {
  void refreshEffective().then(() => refreshLayer()).catch((e: unknown) => {
    loadError.value = errText(e)
  })
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 text-sm">
    <div class="flex flex-none items-center justify-between">
      <h3 class="text-sm font-medium text-muted-foreground">MCP 服务器（项目 / 全局两层，同名项目覆盖）</h3>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button variant="ghost" size="sm" :disabled="reloading" @click="reloadAgent">
            <RotateCw class="size-3.5" :class="reloading ? 'animate-spin motion-reduce:animate-none' : ''" />
            重载配置
          </Button>
        </TooltipTrigger>
        <TooltipContent>重建 agent 使配置文件手工改动生效</TooltipContent>
      </Tooltip>
    </div>

    <Alert v-if="loadError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
      {{ loadError }}
    </Alert>

    <!-- 有效面（合并配置 × 连接状态） -->
    <section class="flex flex-col">
      <h4 class="text-sm font-medium text-muted-foreground">生效中的服务器</h4>
      <p v-if="loading" class="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoaderCircle class="size-3.5 animate-spin motion-reduce:animate-none" />
        连接探测中…
      </p>
      <ul v-else-if="serverViews.length > 0" class="mt-1 flex flex-col">
        <li
          v-for="view in serverViews"
          :key="`${view.source}:${view.name}`"
          class="flex items-center gap-2 border-b py-2 last:border-b-0"
        >
          <span class="size-1.5 flex-none rounded-full" :class="STATUS_META[view.status].dot" aria-hidden="true" />
          <span class="truncate font-mono text-xs">{{ view.name }}</span>
          <Badge variant="secondary">{{ SOURCE_LABELS[view.source] }}</Badge>
          <span class="flex-none text-xs text-muted-foreground">{{ view.transportType }}</span>
          <span v-if="view.disabled" class="flex-none text-xs text-muted-foreground">已停用</span>
          <span class="ml-auto flex-none text-xs text-muted-foreground">
            <template v-if="view.status === 'connected'">{{ view.toolCount }} 个工具</template>
            <template v-else>{{ STATUS_META[view.status].label }}</template>
          </span>
          <p v-if="view.lastError !== null" class="w-full truncate text-xs text-destructive" :title="view.lastError">
            {{ view.lastError }}
          </p>
        </li>
      </ul>
      <p v-else class="mt-1 text-muted-foreground">
        未配置任何 MCP server（配置存放于 &lt;项目&gt;/.anfogame/mcp.json 与 ~/.anfogame/mcp.json）。
      </p>
    </section>

    <!-- 配置编辑（两层） -->
    <section class="flex flex-col">
      <div class="flex items-center justify-between">
        <h4 class="text-sm font-medium text-muted-foreground">配置编辑</h4>
        <Button variant="ghost" size="sm" :disabled="editing !== null" @click="openNew">
          <Plus class="size-3.5" />
          新增
        </Button>
      </div>

      <div class="mt-1 flex gap-0.5 rounded-md border p-0.5">
        <Button
          v-for="l in (['project', 'global'] as const)"
          :key="l"
          variant="ghost"
          class="h-auto flex-1 rounded-md px-2 py-1 text-xs"
          :class="layer === l ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50'"
          @click="onLayerChange(l)"
        >
          {{ l === 'project' ? '本项目（.anfogame/mcp.json）' : '全局（~/.anfogame/mcp.json）' }}
        </Button>
      </div>

      <p v-if="entriesLoading" class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoaderCircle class="size-3.5 animate-spin motion-reduce:animate-none" />
        读取配置…
      </p>
      <template v-else-if="editing === null">
        <ul v-if="Object.keys(entries).length > 0" class="mt-1 flex flex-col">
          <li
            v-for="(entry, name) in entries"
            :key="name"
            class="flex items-center gap-2 border-b py-2 last:border-b-0"
          >
            <span class="truncate font-mono text-xs">{{ name }}</span>
            <span class="flex-none text-xs text-muted-foreground">{{ TYPE_LABELS[entry.type] }}</span>
            <span v-if="entry.disabled === true" class="flex-none text-xs text-muted-foreground">已停用</span>
            <div class="ml-auto flex flex-none gap-1">
              <Button variant="ghost" size="sm" @click="openEdit(String(name))">编辑</Button>
              <Button variant="ghost" size="sm" class="text-destructive hover:text-destructive" @click="remove(String(name))">删除</Button>
            </div>
          </li>
        </ul>
        <p v-else class="mt-1 text-muted-foreground">该层暂无配置。</p>
      </template>

      <!-- 编辑表单（新增/编辑共用） -->
      <div v-else class="mt-2 flex flex-col gap-3 rounded-md border bg-muted/30 p-4">
        <div class="flex gap-3">
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <Label for="mcp-name">名称（{{ editing.isNew ? '仅限字母/数字/._-，不含 __' : '不可修改' }}）</Label>
            <Input id="mcp-name" v-model="editing.form.name" class="font-mono" placeholder="context7" :disabled="submitting || !editing.isNew" />
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>类型</Label>
            <Select :model-value="editing.form.type" :disabled="submitting" @update:model-value="onTransportTypeChange">
              <SelectTrigger class="w-44">
                <!-- 必用 SelectValue：注册 valueElement（item-aligned 定位参照）；自绘 span 会让下拉落在视口角落 -->
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stdio">stdio 进程</SelectItem>
                <SelectItem value="sse">SSE</SelectItem>
                <SelectItem value="streamableHttp">HTTP (streamable)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <template v-if="editing.form.type === 'stdio'">
          <div class="flex flex-col gap-1.5">
            <Label for="mcp-command">启动命令</Label>
            <Input id="mcp-command" v-model="editing.form.command" class="font-mono" placeholder="npx -y @modelcontextprotocol/server-filesystem D:\path" :disabled="submitting" />
          </div>
          <div class="flex flex-col gap-1.5">
            <Label for="mcp-args">参数（每行一个）</Label>
            <Input id="mcp-args" v-model="editing.form.argsText" class="font-mono" :disabled="submitting" />
          </div>
          <div class="flex gap-3">
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <Label for="mcp-cwd">工作目录（可选）</Label>
              <Input id="mcp-cwd" v-model="editing.form.cwd" class="font-mono" :disabled="submitting" />
            </div>
            <div class="flex w-32 flex-none flex-col gap-1.5">
              <Label for="mcp-timeout">超时秒（可选）</Label>
              <Input id="mcp-timeout" v-model="editing.form.timeout" class="font-mono" placeholder="60" :disabled="submitting" />
            </div>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label for="mcp-env">环境变量（每行 KEY=VALUE）</Label>
            <Input id="mcp-env" v-model="editing.form.envText" class="font-mono" :disabled="submitting" />
          </div>
        </template>
        <template v-else>
          <div class="flex flex-col gap-1.5">
            <Label for="mcp-url">URL</Label>
            <Input id="mcp-url" v-model="editing.form.url" class="font-mono" placeholder="https://example.com/mcp" :disabled="submitting" />
          </div>
          <div class="flex flex-col gap-1.5">
            <Label for="mcp-headers">请求头（每行 KEY: VALUE；可携带鉴权 token）</Label>
            <Input id="mcp-headers" v-model="editing.form.headersText" class="font-mono" :disabled="submitting" />
          </div>
          <div class="flex w-32 flex-col gap-1.5">
            <Label for="mcp-timeout2">超时秒（可选）</Label>
            <Input id="mcp-timeout2" v-model="editing.form.timeout" class="font-mono" placeholder="60" :disabled="submitting" />
          </div>
        </template>

        <label class="flex cursor-pointer items-center gap-2">
          <Checkbox :model-value="editing?.form.disabled ?? false" :disabled="submitting" @update:model-value="onDisabledChange" />
          停用（保留配置但不连接）
        </label>

        <Alert v-if="submitError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
          {{ submitError }}
        </Alert>

        <div class="flex justify-end gap-2">
          <Button variant="outline" :disabled="submitting" @click="exitEdit">取消</Button>
          <Button :disabled="submitting" @click="save">
            <LoaderCircle v-if="submitting" class="size-4 animate-spin motion-reduce:animate-none" />
            保存
          </Button>
        </div>
      </div>
    </section>

    <Alert v-if="reloadError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
      {{ reloadError }}
    </Alert>
  </div>
</template>
