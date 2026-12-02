/**
 * Connector：基于 provider 的 LLM 连接实例（跨 Project 共享；chat 发送时按载荷指定的连接装配）。
 *
 * 存储 = `~/.anfogame/connectors.json`（与 mcp.json 全局层同目录先例；原子写回 temp + rename）。
 * apiKey 加密载体自描述（`{enc:'safeStorage'|'plain', data}`），加密实现可注入：
 * 生产 = Electron safeStorage（apikey-cipher.ts，组合根 companion 注入）；
 * bun 脚本 / 单测 = plain 直通（同机 DPAPI 本就等价于同用户可解，脚本场景无更高要求）。
 * 域规则 SSOT 在本模块（buildConnectorRecord / pickSendConnector / resolveConnectorBaseUrl）；
 * ChatService 只做 run 互斥门。
 *
 * 错误语义（对齐 MCP 两层约定）：文件级结构损坏 = E_CONNECTOR_CONFIG fail-fast；
 * 单条目 apiKey 密文形态非法/无法解密 = 隔离跳过 + warn 留痕，不拖垮其余条目。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { ConnectorSaveInput } from '../../shared/ipc'
import { providerDescriptorOf, type ProviderDescriptor } from './providers'

/* ----------------------------- 加密抽象 ----------------------------- */

/** apiKey 密文载体（自描述形态；落盘恒密文，明文只存在于内存面）。 */
export type ApiKeyCipherText = { enc: 'plain'; data: string } | { enc: 'safeStorage'; data: string }

export interface ApiKeyCipher {
  encrypt(plain: string): ApiKeyCipherText
  decrypt(cipher: ApiKeyCipherText): string
}

/** plain 直通实现（bun 脚本 / 单测注入；生产组合根注入 safeStorage 实现）。 */
export function createPlainCipher(): ApiKeyCipher {
  return {
    encrypt: (plain) => ({ enc: 'plain', data: plain }),
    decrypt: (cipher) => {
      // 形态不匹配即抛（如 safeStorage 密文落到脚本环境）：静默把密文当明文用会发垃圾鉴权，必须 fail-fast
      if (cipher.enc !== 'plain') throw new Error(`apiKey 密文形态不匹配: ${cipher.enc}（当前实现为 plain）`)
      return cipher.data
    }
  }
}

/** 密文载体形状守卫（磁盘反序列化的信任边界；未知 enc = 形状非法）。 */
export function isApiKeyCipherText(v: unknown): v is ApiKeyCipherText {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return (r['enc'] === 'plain' || r['enc'] === 'safeStorage') && typeof r['data'] === 'string'
}

/* ----------------------------- 记录与视图 ----------------------------- */

/** 连接记录（内存面：apiKey 已解密；落盘前由 store 重新加密）。 */
export interface ConnectorRecord {
  id: string
  name: string
  /** providers.ts 目录键 */
  providerId: string
  /**
   * 可用模型有效集 = provider 目录清单 ∪ connector 额外添加（customModels）。
   * 内存面物化；模型是复数的——选择器按连接分组展示组内全部模型。
   */
  models: string[]
  /** 解密后明文 */
  apiKey: string
  /** null = 用 provider 目录默认端点 */
  baseUrl: string | null
  /** 启用：停用 = 保留配置但不出现在模型选择器、发送拒绝 */
  enabled: boolean
  createdAt: string
}

interface StoredConnector {
  id: string
  name: string
  providerId: string
  /** connector 额外添加的模型增量（有效集 = provider 目录清单 ∪ 此清单；SSOT = providers.ts 目录） */
  customModels: string[]
  apiKeyCipher: ApiKeyCipherText
  baseUrl: string | null
  enabled: boolean
  createdAt: string
}

interface ConnectorsFile {
  /** 旧「全局激活」遗留键：已退役无语义，装载忽略、落盘不再写出 */
  activeId?: unknown
  connectors: StoredConnector[]
}

/** 落盘文件形状守卫（顶层结构；单条目由逐条隔离处理）。 */
function isConnectorsFileShape(v: unknown): v is { connectors: unknown[] } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  return Array.isArray((v as Record<string, unknown>)['connectors'])
}

/* ----------------------------- 存储 ----------------------------- */

export class ConnectorsStore {
  private readonly rootDir: string
  private readonly cipher: ApiKeyCipher

  constructor(deps: { rootDir: string; cipher: ApiKeyCipher }) {
    this.rootDir = deps.rootDir
    this.cipher = deps.cipher
  }

  private get filePath(): string {
    return path.join(this.rootDir, 'connectors.json')
  }

  /**
   * 装载 + 解密。文件不存在 = 未配置（常态）；顶层结构损坏 fail-fast（E_CONNECTOR_CONFIG）；
   * 单条目密文形状非法或解密失败 = 隔离跳过（warn 留痕），不拖垮其余条目。
   */
  load(): { connectors: ConnectorRecord[] } {
    if (!existsSync(this.filePath)) return { connectors: [] }
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch (e) {
      throw new ServiceError('E_CONNECTOR_CONFIG', `连接配置文件损坏: ${this.filePath}（${e instanceof Error ? e.message : String(e)}）`)
    }
    if (!isConnectorsFileShape(raw)) {
      throw new ServiceError('E_CONNECTOR_CONFIG', `连接配置文件结构非法: ${this.filePath}（顶层须为 {connectors[]}）`)
    }
    const connectors: ConnectorRecord[] = []
    for (const entry of raw.connectors) {
      const rec = this.decryptEntry(entry)
      if (rec !== null) connectors.push(rec)
    }
    return { connectors }
  }

  /** 加密 + 原子写回（temp + 同目录 rename；父目录自动创建）。customModels 只存目录外增量（provider 目录 = 模型清单 SSOT）。 */
  save(connectors: readonly ConnectorRecord[]): void {
    const file: ConnectorsFile = {
      connectors: connectors.map((c) => {
        const provider = providerDescriptorOf(c.providerId)
        return {
          id: c.id,
          name: c.name,
          providerId: c.providerId,
          customModels: c.models.filter((m) => !provider.models.some((pm) => pm.id === m)),
          apiKeyCipher: this.cipher.encrypt(c.apiKey),
          baseUrl: c.baseUrl,
          enabled: c.enabled,
          createdAt: c.createdAt
        }
      })
    }
    mkdirSync(this.rootDir, { recursive: true })
    const tmp = `${this.filePath}.tmp`
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
    renameSync(tmp, this.filePath)
  }

  private decryptEntry(entry: unknown): ConnectorRecord | null {
    const base = (v: Record<string, unknown>): ConnectorRecord | null => {
      for (const key of ['id', 'name', 'providerId', 'createdAt'] as const) {
        if (typeof v[key] !== 'string') {
          logger.warn('connector 条目字段缺失被跳过', { file: this.filePath, key })
          return null
        }
      }
      if (v['baseUrl'] !== null && typeof v['baseUrl'] !== 'undefined' && typeof v['baseUrl'] !== 'string') {
        logger.warn('connector 条目 baseUrl 形态非法被跳过', { file: this.filePath })
        return null
      }
      // enabled 缺省 = true（存量配置兼容：字段引入前保存的连接视为启用）
      if (v['enabled'] !== undefined && typeof v['enabled'] !== 'boolean') {
        logger.warn('connector 条目 enabled 形态非法被跳过', { file: this.filePath })
        return null
      }
      if (!isApiKeyCipherText(v['apiKeyCipher'])) {
        logger.warn('connector 条目 apiKey 密文形态非法被跳过', { file: this.filePath })
        return null
      }
      // 模型增量：customModels 数组（全 string 去重）；旧单值 modelId 字段迁移——目录内忽略，目录外进增量（保证旧连接不丢模型）
      const providerId = v['providerId'] as string
      let provider: ProviderDescriptor
      try {
        provider = providerDescriptorOf(providerId)
      } catch {
        // 目录外 provider 无法计算有效模型集：条目隔离跳过（warn 留痕）
        logger.warn('connector 条目 provider 不在目录内被跳过', { file: this.filePath, providerId })
        return null
      }
      let customModels: string[]
      if (v['customModels'] === undefined) {
        const legacy = typeof v['modelId'] === 'string' ? v['modelId'].trim() : ''
        customModels = legacy !== '' && !provider.models.some((pm) => pm.id === legacy) ? [legacy] : []
      } else if (Array.isArray(v['customModels']) && v['customModels'].every((x) => typeof x === 'string')) {
        customModels = [...new Set((v['customModels'] as string[]).map((m) => m.trim()).filter((m) => m !== ''))]
      } else {
        logger.warn('connector 条目 customModels 形态非法被跳过', { file: this.filePath })
        return null
      }
      const models = [...new Set([...provider.models.map((pm) => pm.id), ...customModels])]
      if (models.length === 0) {
        logger.warn('connector 条目无可用模型被跳过', { file: this.filePath })
        return null
      }
      try {
        return {
          id: v['id'] as string,
          name: v['name'] as string,
          providerId,
          models,
          apiKey: this.cipher.decrypt(v['apiKeyCipher']),
          baseUrl: (v['baseUrl'] ?? null) as string | null,
          enabled: (v['enabled'] ?? true) as boolean,
          createdAt: v['createdAt'] as string
        }
      } catch (e) {
        logger.warn('connector 条目解密失败被跳过', {
          file: this.filePath,
          error: e instanceof Error ? e.message : String(e)
        })
        return null
      }
    }
    if (typeof entry !== 'object' || entry === null) {
      logger.warn('connector 条目形态非法被跳过', { file: this.filePath })
      return null
    }
    return base(entry as Record<string, unknown>)
  }
}

/* ----------------------------- 域规则（SSOT） ----------------------------- */

/**
 * 保存输入 → 记录（新建 / 更新同一入口）。
 * - name 非空 + 兄弟集合内唯一（E_CONNECTOR_NAME_CONFLICT）；
 * - providerId 必须在目录内（E_CONNECTOR_PROVIDER_MISSING）；
 * - customModels：connector 额外添加的模型增量（未传 = 保留原增量；新建缺省 []）——
 *   有效模型集 = provider 目录清单 ∪ customModels，且必须 ≥1（否则连接无任何可选模型，拒绝保存）；
 * - baseUrl：目录无默认端点的 provider 必填，其余空值回落 null（用默认）；
 * - apiKey：新建必填非空；更新留空 = 保留原值；
 * - enabled：缺省 true；更新未传 = 保留原值（PATCH 语义：缺省 ≠ 重置）。
 */
export function buildConnectorRecord(
  input: ConnectorSaveInput,
  existing: ConnectorRecord | undefined,
  siblings: readonly ConnectorRecord[]
): ConnectorRecord {
  const name = input.name.trim()
  if (name === '') throw new ServiceError('E_CONNECTOR_BAD_INPUT', '连接名称不能为空')
  if (siblings.some((c) => c.name === name && c.id !== input.id)) {
    throw new ServiceError('E_CONNECTOR_NAME_CONFLICT', `连接名称已存在: ${name}`)
  }
  const provider = providerDescriptorOf(input.providerId)
  const apiKey = (input.apiKey ?? '').trim()
  if (existing === undefined && apiKey === '') throw new ServiceError('E_CONNECTOR_BAD_INPUT', 'apiKey 不能为空')
  const baseUrl = resolveConnectorBaseUrl(input.baseUrl, provider, { optional: true })
  // 目录无默认端点（custom）且未填 baseUrl：保存期即拒绝（fail-fast），不留到 send 期才暴露
  if (baseUrl === null && provider.defaultBaseUrl === null) {
    throw new ServiceError('E_CONNECTOR_BAD_INPUT', `provider「${provider.label}」必须填写 baseUrl（该 provider 无默认端点）`)
  }
  const customModels = input.customModels ?? existing?.models.filter((m) => !provider.models.some((pm) => pm.id === m)) ?? []
  const models = [...new Set([...provider.models.map((pm) => pm.id), ...customModels.map((m) => m.trim()).filter((m) => m !== '')])]
  if (models.length === 0) {
    throw new ServiceError('E_CONNECTOR_BAD_INPUT', '至少需要一个可用模型（provider 目录清单或额外添加）')
  }
  return {
    id: existing?.id ?? randomUUID(),
    name,
    providerId: provider.id,
    models,
    apiKey: apiKey !== '' ? apiKey : (existing?.apiKey ?? ''),
    baseUrl,
    enabled: input.enabled ?? existing?.enabled ?? true,
    createdAt: existing?.createdAt ?? new Date().toISOString()
  }
}

/**
 * 发送连接解析（per-send 装配入口）：按载荷的 (connectorId, modelId) 解析——
 * 连接不存在/停用，或该连接的可用模型集不含此 modelId → E_CHAT_NO_CONNECTOR
 * 结构化拒绝（fail-fast，不静默回落其他连接/模型）。
 */
export function pickSendConnector(connectors: readonly ConnectorRecord[], id: string, modelId: string): { connector: ConnectorRecord; modelId: string } {
  const hit = connectors.find((c) => c.id === id)
  if (hit === undefined) {
    throw new ServiceError('E_CHAT_NO_CONNECTOR', '所选模型连接不存在（已被删除）：请在输入区模型选择器重新选择')
  }
  if (!hit.enabled) {
    throw new ServiceError('E_CHAT_NO_CONNECTOR', `所选模型连接已停用:「${hit.name}」——请在 设置 → 连接 重新启用或另选连接`)
  }
  if (!hit.models.includes(modelId)) {
    throw new ServiceError('E_CHAT_NO_CONNECTOR', `连接「${hit.name}」不含模型 ${modelId}（模型清单已变更）：请重新选择`)
  }
  return { connector: hit, modelId }
}

/**
 * 端点解析（connector 覆盖 > 目录默认）——重载区分两态：
 * optional=true（保存路径）：目录有默认端点时空值回落默认，无默认端点返回 null；
 * optional=false（测试/运行路径）：必得非空 URL（无默认端点且未覆盖 → 结构化拒绝）。
 */
export function resolveConnectorBaseUrl(override: string | null | undefined, provider: ProviderDescriptor, opts: { optional: true }): string | null
export function resolveConnectorBaseUrl(override: string | null | undefined, provider: ProviderDescriptor, opts: { optional: false }): string
export function resolveConnectorBaseUrl(override: string | null | undefined, provider: ProviderDescriptor, opts: { optional: boolean }): string | null {
  const trimmed = (override ?? '').trim()
  if (trimmed !== '') return trimmed
  if (provider.defaultBaseUrl !== null && provider.defaultBaseUrl !== '') return provider.defaultBaseUrl
  if (opts.optional) return null
  throw new ServiceError('E_CONNECTOR_BAD_INPUT', `provider「${provider.label}」未提供 baseUrl（该 provider 无默认端点，必须显式填写）`)
}

/** apiKey 掩码回显（IPC 面恒掩码，明文不出主进程）。 */
export function maskApiKey(key: string): string {
  if (key.length <= 8) return '••••••••'
  return `${key.slice(0, 2)}••••${key.slice(-4)}`
}
