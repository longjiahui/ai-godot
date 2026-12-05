<script setup lang="ts">
/**
 * 设置 → 连接 面板：LLM connector CRUD（跨项目共享；chat 发送时由模型选择器按次指定连接+模型）。
 * - provider 目录由后端定义；connector 可用模型 = provider 目录清单 ∪ 额外添加（编辑器：目录清单
 *   勾选 + 自定义模型 chips 增删），模型是复数的；
 * - enabled（Switch）：停用 = 保留配置但不出现在模型选择器、发送拒绝；
 * - apiKey 恒掩码回显；编辑留空 = 保留已存密钥；
 * - 保存/删除由 main 校验 + 原子写回（连接变更 per-send 生效，运行中放行不互斥）；
 * - 「测试连接」显式点击触发（GET /models 探测鉴权，零 token 成本）。
 * 数据源 = useConnectors 单例（与输入区模型选择器共享同一份状态）。
 */
import { computed, onMounted, ref } from 'vue'
import { Image as ImageIcon, LoaderCircle, PlugZap, Plus, X } from 'lucide-vue-next'
import { dialogs } from 'virtual:dialogs'
import { callShell, ShellError } from '@/lib/shell'
import { useConnectors } from '@/composables/useConnectors'
import { Input } from '@/components/anfo'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { ConnectorSaveInput, ConnectorTestResult, ConnectorView } from '../../../../shared/ipc'

const {
  providers,
  connectors,
  loading,
  refresh,
  saveConnector,
  removeConnector,
  toggleEnabled,
  providerLabel
} = useConnectors()

const loadError = ref<string | null>(null)
const opError = ref<string | null>(null)

function errText(e: unknown): string {
  return e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
}

/* ----------------------------- 表单 ----------------------------- */

interface ConnectorForm {
  id?: string
  name: string
  providerId: string
  /** 当前编辑的可用模型集合（provider 目录 ∪ 自定义；保存时目录外部分落 customModels） */
  models: string[]
  customInput: string
  apiKey: string
  baseUrl: string
  enabled: boolean
}

const editing = ref<ConnectorForm | null>(null)
const submitting = ref(false)
const testing = ref(false)
const testResult = ref<ConnectorTestResult | null>(null)
const submitError = ref<string | null>(null)

const activeProvider = computed(() => providers.value.find((p) => p.id === editing.value?.providerId) ?? null)
/** 目录模型条目（id + vision 标注；勾选列表迭代用）。 */
const providerModels = computed(() => activeProvider.value?.models ?? [])
/** 目录模型 id 集（差集/展开等 string 运算用）。 */
const providerModelIds = computed(() => providerModels.value.map((m) => m.id))
/** 自定义模型（集合内非目录项）。 */
const customModels = computed(() => editing.value?.models.filter((m) => !providerModelIds.value.includes(m)) ?? [])
const baseUrlPlaceholder = computed(() => {
  if (editing.value === null) return ''
  const def = activeProvider.value?.defaultBaseUrl ?? null
  return def !== null ? def : '必填：https://…/v1（OpenAI 兼容端点）'
})
/** 编辑中连接的 apiKey 掩码。 */
const editingMask = computed<string | null>(() => {
  const id = editing.value?.id
  if (id === undefined) return null
  return connectors.value.find((c) => c.id === id)?.apiKeyMasked ?? null
})

function emptyForm(): ConnectorForm {
  const first = providers.value[0]
  return {
    name: '',
    providerId: first?.id ?? '',
    models: (first?.models ?? []).map((m) => m.id),
    customInput: '',
    apiKey: '',
    baseUrl: '',
    enabled: true
  }
}

function formOf(view: ConnectorView): ConnectorForm {
  return {
    id: view.id,
    name: view.name,
    providerId: view.providerId,
    models: [...view.models],
    customInput: '',
    apiKey: '',
    baseUrl: view.baseUrl ?? '',
    enabled: view.enabled
  }
}

function openNew(): void {
  opError.value = null
  testResult.value = null
  editing.value = emptyForm()
}

function openEdit(view: ConnectorView): void {
  opError.value = null
  testResult.value = null
  editing.value = formOf(view)
}

function exitEdit(): void {
  editing.value = null
  submitError.value = null
  testResult.value = null
}

function onProviderChange(next: unknown): void {
  if (editing.value === null) return
  // 目录切换：保留手填的自定义模型，目录清单回到新 provider 的默认清单（原目录项已无意义）
  const keep = customModels.value
  const id = String(next)
  editing.value.providerId = id
  editing.value.models = [...(providers.value.find((p) => p.id === id)?.models ?? []).map((m) => m.id), ...keep]
}

function toggleModel(model: string, checked: boolean): void {
  if (editing.value === null) return
  const set = new Set(editing.value.models)
  if (checked) set.add(model)
  else set.delete(model)
  editing.value.models = [...set]
}

function addCustom(): void {
  if (editing.value === null) return
  const id = editing.value.customInput.trim()
  if (id === '' || editing.value.models.includes(id)) return
  editing.value.models = [...editing.value.models, id]
  editing.value.customInput = ''
}

function removeCustom(model: string): void {
  if (editing.value === null) return
  editing.value.models = editing.value.models.filter((m) => m !== model)
}

function payloadOf(form: ConnectorForm): ConnectorSaveInput {
  const provider = providers.value.find((p) => p.id === form.providerId)
  return {
    ...(form.id !== undefined ? { id: form.id } : {}),
    name: form.name.trim(),
    providerId: form.providerId,
    // 目录外部分 = 额外添加增量（目录清单项由 provider 目录 SSOT 承担，不落盘）
    customModels: form.models.filter((m) => !(provider?.models.some((pm) => pm.id === m) ?? false)),
    ...(form.apiKey.trim() !== '' ? { apiKey: form.apiKey.trim() } : {}),
    ...(form.baseUrl.trim() !== '' ? { baseUrl: form.baseUrl.trim() } : { baseUrl: null }),
    enabled: form.enabled
  }
}

async function save(): Promise<void> {
  const form = editing.value
  if (form === null || submitting.value) return
  if (form.name.trim() === '') {
    submitError.value = '连接名称不能为空'
    return
  }
  if (form.models.length === 0) {
    submitError.value = '至少保留一个可用模型（勾选目录清单或添加自定义模型）'
    return
  }
  if (form.id === undefined && form.apiKey.trim() === '') {
    submitError.value = 'apiKey 不能为空'
    return
  }
  if ((activeProvider.value?.defaultBaseUrl ?? null) === null && form.baseUrl.trim() === '') {
    submitError.value = '该 provider 无默认端点，必须填写 baseUrl'
    return
  }
  submitting.value = true
  submitError.value = null
  try {
    await saveConnector(payloadOf(form))
    exitEdit()
  } catch (e) {
    submitError.value = errText(e)
  } finally {
    submitting.value = false
  }
}

async function test(): Promise<void> {
  const form = editing.value
  if (form === null || testing.value) return
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await callShell(window.shell.chatConnectorTest(payloadOf(form)))
  } catch (e) {
    testResult.value = { ok: false, detail: errText(e) }
  } finally {
    testing.value = false
  }
}

async function remove(view: ConnectorView): Promise<void> {
  const confirmed = await dialogs.ConfirmDialog({
    title: '删除模型连接',
    message: `将删除「${view.name}」（写入 ~/.anfogame/connectors.json）。若它正被模型选择器选中，发送前需另选连接。`,
    confirmLabel: '删除',
    danger: true
  })
  if (!(confirmed.type === 'resolve' && 'value' in confirmed && confirmed.value === true)) return
  opError.value = null
  try {
    await removeConnector(view.id)
    if (editing.value?.id === view.id) exitEdit()
  } catch (e) {
    opError.value = errText(e)
  }
}

async function onToggle(view: ConnectorView): Promise<void> {
  opError.value = null
  try {
    await toggleEnabled(view)
  } catch (e) {
    opError.value = errText(e)
  }
}

onMounted(() => {
  void refresh().catch((e: unknown) => {
    loadError.value = errText(e)
  })
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 text-sm">
    <Alert v-if="loadError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
      {{ loadError }}
    </Alert>

    <!-- 操作错误（列表 toggle/save 等即时反馈）：固定在面板顶部，开关操作视线内必可见 -->
    <Alert v-if="opError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
      {{ opError }}
    </Alert>

    <!-- 列表（启用 Switch + 行内操作） -->
    <section class="flex flex-col">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-medium text-muted-foreground">模型连接（跨项目共享；chat 发送时按选择器指定）</h3>
        <Button variant="ghost" size="sm" :disabled="editing !== null" @click="openNew">
          <Plus class="size-3.5" />
          新增
        </Button>
      </div>

      <p v-if="loading" class="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoaderCircle class="size-3.5 animate-spin motion-reduce:animate-none" />
        读取中…
      </p>
      <ul v-else-if="connectors.length > 0" class="mt-1 flex flex-col">
        <li
          v-for="view in connectors"
          :key="view.id"
          class="flex items-center gap-2.5 border-b py-2 last:border-b-0"
        >
          <Switch
            :model-value="view.enabled"
            :aria-label="`${view.enabled ? '停用' : '启用'} ${view.name}`"
            @update:model-value="onToggle(view)"
          />
          <div class="flex min-w-0 flex-1 flex-col">
            <div class="flex items-center gap-2">
              <span class="truncate font-medium" :class="view.enabled ? '' : 'text-muted-foreground'">{{ view.name }}</span>
              <Badge variant="secondary">{{ providerLabel(view.providerId) }}</Badge>
              <Badge v-if="!view.enabled" variant="outline" class="text-muted-foreground">已停用</Badge>
            </div>
            <span class="truncate font-mono text-xs text-muted-foreground">
              {{ view.models.join(' / ') }} · {{ view.apiKeyMasked }}
            </span>
          </div>
          <div class="flex flex-none gap-1">
            <Button variant="ghost" size="sm" @click="openEdit(view)">编辑</Button>
            <Button variant="ghost" size="sm" class="text-destructive hover:text-destructive" @click="remove(view)">删除</Button>
          </div>
        </li>
      </ul>
      <p v-else class="mt-1 leading-relaxed text-muted-foreground">
        未配置模型连接——新增一个连接（选择厂商、填入 apiKey）并保持启用，即可在输入区的模型选择器中选用。连接跨项目共享。
      </p>
    </section>

    <!-- 编辑表单（新增/编辑共用） -->
    <div v-if="editing !== null" class="flex flex-col gap-3 rounded-md border bg-muted/30 p-4">
      <div class="flex gap-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label for="connector-name">名称</Label>
          <Input id="connector-name" v-model="editing.name" placeholder="例如：MiniMax 国内" :disabled="submitting" />
        </div>
        <div class="flex flex-col gap-1.5">
          <Label>厂商</Label>
          <Select :model-value="editing.providerId" :disabled="submitting" @update:model-value="onProviderChange">
            <SelectTrigger class="w-44">
              <!-- 必用 SelectValue：注册 valueElement（item-aligned 定位参照）；placeholder 兜底目录外厂商 id 回显 -->
              <SelectValue :placeholder="editing.providerId" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <!-- 可用模型（目录清单勾选 + 自定义 chips；复数） -->
      <div class="flex flex-col gap-1.5">
        <Label>可用模型（provider 清单 ∪ 自定义添加；至少一项）</Label>
        <div v-if="providerModels.length > 0" class="flex flex-wrap gap-x-4 gap-y-1.5">
          <label
            v-for="m in providerModels"
            :key="m.id"
            class="flex cursor-pointer items-center gap-1.5 font-mono text-xs"
          >
            <Checkbox :model-value="editing.models.includes(m.id)" @update:model-value="(v) => toggleModel(m.id, v === true)" />
            {{ m.id }}
            <ImageIcon v-if="m.vision" class="size-3 flex-none text-muted-foreground" aria-hidden="true" />
          </label>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Badge v-for="m in customModels" :key="m" variant="outline" class="gap-1 font-mono text-xs">
            {{ m }}
            <Button
              variant="link"
              :aria-label="`移除自定义模型 ${m}`"
              class="h-auto ml-0.5 gap-0 rounded-md p-0 text-current hover:no-underline hover:text-destructive [&_svg]:size-3"
              @click="removeCustom(m)"
            >
              <X />
            </Button>
          </Badge>
          <div class="flex items-center gap-1.5">
            <Input
              v-model="editing.customInput"
              class="h-7 w-44 font-mono text-xs"
              placeholder="添加自定义模型 ID"
              :disabled="submitting"
              @keydown.enter.prevent="addCustom"
            />
            <Button variant="outline" size="sm" :disabled="submitting || editing.customInput.trim() === ''" @click="addCustom">
              <Plus class="size-3.5" />
              添加
            </Button>
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <Label for="connector-apikey">
          apiKey{{ editingMask !== null ? `（已存 ${editingMask}，留空 = 不变更）` : '' }}
        </Label>
        <Input
          id="connector-apikey"
          v-model="editing.apiKey"
          type="password"
          autocomplete="off"
          class="font-mono"
          :placeholder="editing.id !== undefined ? '••••••••' : 'sk-…'"
          :disabled="submitting"
        />
      </div>

      <div class="flex flex-col gap-1.5">
        <Label for="connector-baseurl">
          baseUrl（{{ (activeProvider?.defaultBaseUrl ?? null) === null ? '必填' : '可选覆盖，留空用默认' }}）
        </Label>
        <Input
          id="connector-baseurl"
          v-model="editing.baseUrl"
          class="font-mono"
          :placeholder="baseUrlPlaceholder"
          :disabled="submitting"
        />
      </div>

      <div class="flex items-center gap-2">
        <Switch id="connector-enabled" v-model="editing.enabled" :disabled="submitting" />
        <Label for="connector-enabled" class="cursor-pointer font-normal">启用（出现在输入区模型选择器中；停用则保留配置但不可选）</Label>
      </div>

      <!-- 测试连接（显式触发；零 token 探测） -->
      <div class="flex items-center gap-2">
        <Button variant="outline" size="sm" :disabled="testing || submitting" @click="test">
          <LoaderCircle v-if="testing" class="size-3.5 animate-spin motion-reduce:animate-none" />
          <PlugZap v-else class="size-3.5" />
          测试连接
        </Button>
        <span
          v-if="testResult !== null"
          class="min-w-0 flex-1 truncate text-xs"
          :class="testResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'"
          :title="testResult.detail"
        >
          {{ testResult.detail }}
        </span>
      </div>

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
  </div>
</template>
