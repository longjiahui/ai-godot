/**
 * 连接数据单源（模块级单例）：模型选择器（StagePromptInput）与设置面板（ConnectorsPanel）
 * 共享同一份 providers/connectors 状态与 CRUD 动作，连接变更经 refresh 广播到所有消费者。
 *
 * 选择器选中值 = (connectorId, modelId) 复合（`id::model`），localStorage 记忆（origin 级：
 * 所有项目窗口一致——连接本就全局共享，语义自洽）；记忆值不在启用连接的模型集内（被删/停用/
 * 模型清单变更）→ 回落第一个启用连接的第一个模型。这只是**默认值回落**：
 * 发送仍按实际所选在 main 端 fail-fast 校验（pickSendConnector），不做静默兜底。
 */
import { computed, ref, watch } from 'vue'
import { callShell } from '@/lib/shell'
import type { ConnectorSaveInput, ConnectorView, ProviderView } from '../../../shared/ipc'

const STORAGE_KEY = 'anfogame.chat-connector'

const providers = ref<ProviderView[]>([])
const connectors = ref<ConnectorView[]>([])
const loading = ref(false)
const loaded = ref(false)

/** 启用连接（模型选择器选项面；停用连接保留配置但不出现）。 */
const enabledConnectors = computed(() => connectors.value.filter((c) => c.enabled))

const selectedValue = ref<string | null>(window.localStorage.getItem(STORAGE_KEY))

/** 选中值解析 + 校验（在启用连接的模型集内）；失效 → null。 */
const selectedPair = computed<{ connectorId: string; modelId: string } | null>(() => {
  const raw = selectedValue.value
  if (raw === null) return null
  const sep = raw.indexOf('::')
  if (sep <= 0) return null
  const connectorId = raw.slice(0, sep)
  const modelId = raw.slice(sep + 2)
  const hit = enabledConnectors.value.find((c) => c.id === connectorId)
  if (hit === undefined || !hit.models.includes(modelId)) return null
  return { connectorId, modelId }
})

// 记忆值失效回落：第一个启用连接的第一个模型（默认值回落；不写 localStorage，用户显式选择才记忆）
watch(
  enabledConnectors,
  (list) => {
    if (selectedPair.value !== null) return
    const first = list[0]
    selectedValue.value = first !== undefined ? `${first.id}::${first.models[0] ?? ''}` : null
  },
  { immediate: true }
)

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const [pv, cv] = await Promise.all([callShell(window.shell.chatProviders()), callShell(window.shell.chatConnectors())])
    providers.value = pv
    connectors.value = cv
    loaded.value = true
  } finally {
    loading.value = false
  }
}

/** 惰性单飞首载（选择器与面板共用；已加载则 no-op）。 */
async function ensureLoaded(): Promise<void> {
  if (loaded.value) return
  await refresh()
}

function select(value: string): void {
  selectedValue.value = value
  window.localStorage.setItem(STORAGE_KEY, value)
}

async function saveConnector(input: ConnectorSaveInput): Promise<void> {
  await callShell(window.shell.chatConnectorSave(input))
  await refresh()
}

async function removeConnector(id: string): Promise<void> {
  await callShell(window.shell.chatConnectorDelete(id))
  await refresh()
}

/** 启用切换：按视图值反转落盘（更新路径显式带全量可变字段）。 */
async function toggleEnabled(view: ConnectorView): Promise<void> {
  await callShell(
    window.shell.chatConnectorSave({
      id: view.id,
      name: view.name,
      providerId: view.providerId,
      // IPC 克隆边界：view.models 是 ref 深代理（Proxy），不可结构化克隆——须拷纯数组
      customModels: [...view.models],
      baseUrl: view.baseUrl,
      enabled: !view.enabled
    })
  )
  await refresh()
}

function providerLabel(providerId: string): string {
  return providers.value.find((p) => p.id === providerId)?.label ?? providerId
}

/**
 * 所选模型的视觉（图片输入）能力：目录内模型按 vision 标注返回；
 * 目录外（customModels 自填）/ provider 目录未加载 → null（未知，不提示——标注可能过时，
 * 硬门控会误伤；端点报错由 fail-fast 结构化透出兜底）。
 */
function visionOf(pair: { connectorId: string; modelId: string } | null): boolean | null {
  if (pair === null) return null
  const connector = connectors.value.find((c) => c.id === pair.connectorId)
  if (connector === undefined) return null
  const provider = providers.value.find((p) => p.id === connector.providerId)
  if (provider === undefined) return null
  return provider.models.find((m) => m.id === pair.modelId)?.vision ?? null
}

export function useConnectors() {
  return {
    providers,
    connectors,
    enabledConnectors,
    selectedValue,
    selectedPair,
    loading,
    ensureLoaded,
    refresh,
    select,
    saveConnector,
    removeConnector,
    toggleEnabled,
    providerLabel,
    visionOf
  }
}
