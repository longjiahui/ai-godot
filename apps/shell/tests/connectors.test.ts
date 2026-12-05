/**
 * Connector 存储与域规则单测（临时目录，跑完必清理）：
 * 1) provider 目录：id 唯一、目录查找、minimax 请求体扩展（reasoning_split）；
 * 2) 域规则 SSOT buildConnectorRecord：新建/更新（留空保钥、enabled/customModels 未传保留）/
 *    同名冲突/目录外 provider/custom 无默认端点必填 baseUrl/空模型集拒绝；
 *    pickSendConnector：(连接, 模型) 解析——不存在/停用/模型不在清单 → E_CHAT_NO_CONNECTOR；
 * 3) ConnectorsStore：round-trip（customModels 增量落盘 + 有效集并集）、文件级损坏 fail-fast、
 *    条目级密文形态非法/解密失败/目录外 provider 隔离跳过、enabled 缺省兼容、旧 modelId 迁移；
 * 4) ChatService connector 门面：保存/启停/删除收敛（掩码回显 + 模型集投影）；
 * 5) createProviderFetch：仅目标端点 JSON POST 注入请求体，其余透传；
 * 6) IPC 载荷守卫（isConnectorSavePayload / isConnectorIdPayload / isChatSendPayload）。
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GatewayManager } from '../src/main/gateway/manager'
import { ChatService, createProviderFetch } from '../src/main/chat/chat-service'
import { buildConnectorRecord, ConnectorsStore, createPlainCipher, maskApiKey, pickSendConnector, resolveConnectorBaseUrl } from '../src/main/chat/connectors'
import { PROVIDER_CATALOG, providerDescriptorOf } from '../src/main/chat/providers'
import { ServiceError } from '../src/main/errors'
import { isChatSendPayload, isConnectorIdPayload, isConnectorSavePayload, type ConnectorSaveInput } from '../src/shared/ipc'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'anfogame-connectors-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function captureServiceError(fn: () => unknown): ServiceError {
  try {
    fn()
  } catch (e) {
    if (e instanceof ServiceError) return e
    throw new Error(`应抛 ServiceError，实际抛了: ${String(e)}`)
  }
  throw new Error('应抛 ServiceError，实际未抛')
}

function store(): ConnectorsStore {
  return new ConnectorsStore({ rootDir: path.join(dir, '.anfogame'), cipher: createPlainCipher() })
}

const SAVE_MINIMAX: ConnectorSaveInput = {
  name: 'mm',
  providerId: 'minimax-cn',
  customModels: ['MiniMax-M3'],
  apiKey: 'sk-test-1234567890'
}

/* ----------------------------- provider 目录 ----------------------------- */

describe('provider 白名单目录', () => {
  it('id 唯一且查找命中；目录外 id 结构化拒绝', () => {
    const ids = PROVIDER_CATALOG.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(providerDescriptorOf('minimax-cn').label).toContain('MiniMax')
    expect(() => providerDescriptorOf('nope')).toThrowError(ServiceError)
  })

  it('模型条目为 {id, vision} 形态且 id 在目录内唯一；三家目录含视觉模型（2026-12 刷新清单）', () => {
    for (const p of PROVIDER_CATALOG) {
      expect(new Set(p.models.map((m) => m.id)).size).toBe(p.models.length)
    }
    // DeepSeek：deepseek-flash 原生视觉（V4.1）；deepseek-chat/reasoner 已停用不再列目录
    const ds = providerDescriptorOf('deepseek').models
    expect(ds.find((m) => m.id === 'deepseek-flash')?.vision).toBe(true)
    expect(ds.find((m) => m.id === 'deepseek-v4-pro')?.vision).toBe(false)
    expect(ds.some((m) => m.id === 'deepseek-chat')).toBe(false)
    // GLM：5.4/5.3-flash 视觉、5.3 文本（与 5.4 的差异保留）；4.x 全移除
    const glm = providerDescriptorOf('glm').models
    expect(glm.find((m) => m.id === 'glm-5.4')?.vision).toBe(true)
    expect(glm.find((m) => m.id === 'glm-5.3-flash')?.vision).toBe(true)
    expect(glm.find((m) => m.id === 'glm-5.3')?.vision).toBe(false)
    expect(glm.some((m) => m.id.startsWith('glm-4'))).toBe(false)
    // MiniMax：M3.1-Flash / M3 均视觉；M2.x 移除
    const mm = providerDescriptorOf('minimax-cn').models
    expect(mm.find((m) => m.id === 'MiniMax-M3.1-Flash')?.vision).toBe(true)
    expect(mm.find((m) => m.id === 'MiniMax-M3')?.vision).toBe(true)
    expect(mm.some((m) => m.id === 'MiniMax-M2.5')).toBe(false)
  })

  it('minimax 携带 reasoning_split 请求体扩展；目录均走 openai-compatible 直连面', () => {
    expect(providerDescriptorOf('minimax-cn').requestBody).toEqual({ reasoning_split: true })
    expect(PROVIDER_CATALOG.every((p) => p.providerId === 'openai-compatible')).toBe(true)
  })

  it('resolveConnectorBaseUrl：覆盖 > 目录默认；custom 无默认且必填态拒绝', () => {
    const minimax = providerDescriptorOf('minimax-cn')
    const custom = providerDescriptorOf('custom')
    expect(resolveConnectorBaseUrl('https://proxy.example.com/v1', minimax, { optional: false })).toBe('https://proxy.example.com/v1')
    expect(resolveConnectorBaseUrl('', minimax, { optional: false })).toBe(minimax.defaultBaseUrl)
    expect(resolveConnectorBaseUrl(null, custom, { optional: true })).toBeNull()
    expect(() => resolveConnectorBaseUrl(undefined, custom, { optional: false })).toThrowError(ServiceError)
  })
})

/* ----------------------------- 域规则 SSOT ----------------------------- */

describe('buildConnectorRecord', () => {
  it('新建：字段规整 + 随机 id + baseUrl 缺省回落目录默认 + 模型有效集 = 目录 ∪ 增量', () => {
    const rec = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    expect(rec.name).toBe('mm')
    expect(rec.models).toContain('MiniMax-M3')
    expect(rec.models).toContain('MiniMax-M3.1-Flash') // 目录清单自动并入
    expect(rec.apiKey).toBe('sk-test-1234567890')
    expect(rec.baseUrl).toBe('https://api.minimax.cn/v1')
    expect(rec.id).toBeTruthy()
  })

  it('新建 custom 增量模型进入有效集；custom 清单全为目录项时不重复', () => {
    const custom = buildConnectorRecord({ ...SAVE_MINIMAX, providerId: 'custom', customModels: ['my-model', 'MiniMax-M3'], baseUrl: 'https://x/v1' }, undefined, [])
    expect(custom.models).toEqual(['my-model', 'MiniMax-M3'])
    const dedup = buildConnectorRecord({ ...SAVE_MINIMAX, customModels: ['MiniMax-M3'] }, undefined, [])
    expect(dedup.models).toEqual(['MiniMax-M3.1-Flash', 'MiniMax-M3'])
  })

  it('更新：留空 apiKey 保留原值；customModels 未传保留原增量；显式 false 落 enabled', () => {
    const existing = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    const updated = buildConnectorRecord(
      { id: existing.id, name: 'mm2', providerId: 'minimax-cn' },
      existing,
      [existing]
    )
    expect(updated.id).toBe(existing.id)
    expect(updated.apiKey).toBe(existing.apiKey)
    expect(updated.models).toEqual(existing.models)
    const updatedOff = buildConnectorRecord(
      { id: existing.id, name: 'mm', providerId: 'minimax-cn', enabled: false, customModels: [] },
      existing,
      [existing]
    )
    expect(updatedOff.enabled).toBe(false)
    expect(updatedOff.models).toEqual(['MiniMax-M3.1-Flash', 'MiniMax-M3'])
  })

  it('同名冲突 / 目录外 provider / 空 apiKey（新建）/ 空模型集 / custom 缺 baseUrl 一律拒绝', () => {
    const existing = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    expect(captureServiceError(() => buildConnectorRecord({ ...SAVE_MINIMAX }, undefined, [existing])).code).toBe('E_CONNECTOR_NAME_CONFLICT')
    expect(captureServiceError(() => buildConnectorRecord({ ...SAVE_MINIMAX, providerId: 'nope' }, undefined, [])).code).toBe('E_CONNECTOR_PROVIDER_MISSING')
    // 有目录清单的 provider：customModels 空 = 有效集回落目录清单，合法（不拒绝）
    expect(buildConnectorRecord({ name: 'x', providerId: 'minimax-cn', customModels: [], apiKey: 'k' }, undefined, []).models.length).toBeGreaterThan(0)
    // 无目录清单（custom）且无有效增量 → 空模型集拒绝
    expect(captureServiceError(() => buildConnectorRecord({ name: 'x', providerId: 'custom', customModels: ['  '], apiKey: 'k', baseUrl: 'https://x/v1' }, undefined, [])).code).toBe('E_CONNECTOR_BAD_INPUT')
    expect(captureServiceError(() => buildConnectorRecord({ name: 'x', providerId: 'custom', customModels: ['m'], apiKey: 'k' }, undefined, [])).code).toBe('E_CONNECTOR_BAD_INPUT')
  })

  it('空名称拒绝', () => {
    expect(captureServiceError(() => buildConnectorRecord({ name: '  ', providerId: 'minimax-cn', customModels: ['m'], apiKey: 'k' }, undefined, [])).code).toBe('E_CONNECTOR_BAD_INPUT')
  })

  it('enabled 语义：缺省 true；更新未传保留原值；显式 false 落值', () => {
    const created = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    expect(created.enabled).toBe(true)
    const updatedKeep = buildConnectorRecord({ id: created.id, name: 'mm', providerId: 'minimax-cn' }, created, [])
    expect(updatedKeep.enabled).toBe(true)
    const updatedOff = buildConnectorRecord({ id: created.id, name: 'mm', providerId: 'minimax-cn', enabled: false }, created, [])
    expect(updatedOff.enabled).toBe(false)
  })
})

/* ----------------------------- pickSendConnector ----------------------------- */

describe('pickSendConnector（per-send 装配入口）', () => {
  it('命中启用连接：返回连接与模型', () => {
    const rec = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    const picked = pickSendConnector([rec], rec.id, 'MiniMax-M3')
    expect(picked.connector.id).toBe(rec.id)
    expect(picked.modelId).toBe('MiniMax-M3')
  })

  it('连接不存在 / 停用 / 模型不在清单 → 同码拒绝（不静默回落）', () => {
    const rec = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    expect(captureServiceError(() => pickSendConnector([], 'missing', 'MiniMax-M3')).code).toBe('E_CHAT_NO_CONNECTOR')
    const off = { ...rec, enabled: false }
    expect(captureServiceError(() => pickSendConnector([off], off.id, 'MiniMax-M3')).code).toBe('E_CHAT_NO_CONNECTOR')
    expect(captureServiceError(() => pickSendConnector([rec], rec.id, 'no-such-model')).code).toBe('E_CHAT_NO_CONNECTOR')
  })
})

/* ----------------------------- 存储 ----------------------------- */

describe('ConnectorsStore', () => {
  it('save → load round-trip（plain 形态落盘 + enabled 持久）', () => {
    const s = store()
    const rec = { ...buildConnectorRecord(SAVE_MINIMAX, undefined, []), enabled: true }
    s.save([rec])
    const loaded = s.load()
    expect(loaded.connectors).toHaveLength(1)
    expect(loaded.connectors[0]).toMatchObject({ id: rec.id, name: 'mm', apiKey: rec.apiKey, providerId: 'minimax-cn', enabled: true })
    // 落盘形态自描述（enc 字段在文件里，明文不直接可见于结构层——plain 形态值为原文本，形态字段恒在）
    const raw = JSON.parse(readFileSync(path.join(dir, '.anfogame', 'connectors.json'), 'utf8')) as { connectors: Array<{ apiKeyCipher: { enc: string } }> }
    expect(raw.connectors[0]?.apiKeyCipher.enc).toBe('plain')
  })

  it('文件级结构损坏 fail-fast（E_CONNECTOR_CONFIG）', () => {
    const s = store()
    mkdirSync(path.join(dir, '.anfogame'), { recursive: true })
    writeFileSync(path.join(dir, '.anfogame', 'connectors.json'), '{ broken', 'utf8')
    expect(captureServiceError(() => s.load()).code).toBe('E_CONNECTOR_CONFIG')
    writeFileSync(path.join(dir, '.anfogame', 'connectors.json'), '[]', 'utf8')
    expect(captureServiceError(() => s.load()).code).toBe('E_CONNECTOR_CONFIG')
  })

  it('文件不存在 = 未配置常态；旧文件无 enabled 字段（缺省兼容 = 启用）', () => {
    expect(store().load()).toEqual({ connectors: [] })
    const s = store()
    const rec = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    s.save([rec])
    const filePath = path.join(dir, '.anfogame', 'connectors.json')
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { connectors: Array<Record<string, unknown>> }
    delete raw.connectors[0]!['enabled']
    // 遗留 activeId 键同时存在 → 忽略不报错（激活语义已退役）
    writeFileSync(filePath, JSON.stringify({ ...raw, activeId: rec.id }), 'utf8')
    const loaded = s.load()
    expect(loaded.connectors).toHaveLength(1)
    expect(loaded.connectors[0]?.enabled).toBe(true)
  })

  it('条目级密文形态非法 = 隔离跳过（不拖垮其余条目）', () => {
    const s = store()
    const good = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    s.save([good])
    const filePath = path.join(dir, '.anfogame', 'connectors.json')
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { connectors: unknown[] }
    raw.connectors.unshift({ id: 'bad', name: 'bad', providerId: 'minimax-cn', customModels: 'not-array', apiKeyCipher: { enc: 'weird', data: 'x' }, baseUrl: null, createdAt: 't' })
    writeFileSync(filePath, JSON.stringify(raw), 'utf8')
    const loaded = s.load()
    expect(loaded.connectors).toHaveLength(1)
    expect(loaded.connectors[0]?.id).toBe(good.id)
  })

  it('旧单值 modelId 文件迁移：目录内并入有效集；目录外进 custom 增量（旧连接不丢模型）', () => {
    const s = store()
    const filePath = path.join(dir, '.anfogame', 'connectors.json')
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(
      filePath,
      JSON.stringify({
        connectors: [
          { id: 'legacy-in', name: 'in', providerId: 'minimax-cn', modelId: 'MiniMax-M3', apiKeyCipher: { enc: 'plain', data: 'k1' }, baseUrl: null, createdAt: 't' },
          { id: 'legacy-out', name: 'out', providerId: 'deepseek', modelId: 'my-fine-tune', apiKeyCipher: { enc: 'plain', data: 'k2' }, baseUrl: null, createdAt: 't' }
        ]
      }),
      'utf8'
    )
    const loaded = s.load()
    expect(loaded.connectors).toHaveLength(2)
    const inRec = loaded.connectors.find((c) => c.id === 'legacy-in')!
    expect(inRec.enabled).toBe(true)
    expect(inRec.models).toContain('MiniMax-M3')
    const outRec = loaded.connectors.find((c) => c.id === 'legacy-out')!
    expect(outRec.models).toContain('my-fine-tune')
    // 迁移后重新保存：增量落盘形态（旧 modelId 字段消失）
    s.save(loaded.connectors)
    const raw2 = JSON.parse(readFileSync(filePath, 'utf8')) as { connectors: Array<Record<string, unknown>> }
    expect(raw2.connectors.every((c) => c['modelId'] === undefined)).toBe(true)
    expect((raw2.connectors.find((c) => c['id'] === 'legacy-out') as Record<string, unknown>)['customModels']).toEqual(['my-fine-tune'])
  })

  it('跨实现密文（safeStorage 形态 + plain 实现）解密失败 = 条目隔离跳过', () => {
    const s = store()
    const good = buildConnectorRecord(SAVE_MINIMAX, undefined, [])
    s.save([good])
    const filePath = path.join(dir, '.anfogame', 'connectors.json')
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { connectors: Array<{ apiKeyCipher: { enc: string; data: string } }> }
    raw.connectors[0]!.apiKeyCipher = { enc: 'safeStorage', data: 'aGk=' }
    writeFileSync(filePath, JSON.stringify(raw), 'utf8')
    expect(s.load().connectors).toHaveLength(0)
  })
})

/* ----------------------------- ChatService 门面 ----------------------------- */

describe('ChatService connector 门面', () => {
  function makeService(homeDir: string): ChatService {
    const gateway = new GatewayManager({
      appRoot: dir,
      dbPath: path.join(dir, 'gw.db'),
      httpPort: 0,
      wsPort: 0,
      projectId: 't',
      projectPath: dir,
      mcpAuth: 'optional'
    })
    return new ChatService({ gateway, projectPath: dir, apiKeyCipher: createPlainCipher(), homeDir }, () => {})
  }

  it('保存 → 列表（掩码回显 + 模型有效集投影 + enabled）→ 启停切换 → 删除', () => {
    const svc = makeService(dir)
    svc.saveConnector({ ...SAVE_MINIMAX, name: 'a' })
    svc.saveConnector({ name: 'b', providerId: 'deepseek', customModels: ['my-fine-tune'], apiKey: 'sk-dddddddddddddd' })
    const views = svc.connectorViews()
    expect(views).toHaveLength(2)
    expect(views.every((v) => v.enabled)).toBe(true)
    expect(views[0]?.apiKeyMasked).toBe(maskApiKey('sk-test-1234567890'))
    expect(views[0]?.models).toContain('MiniMax-M3')
    const a = views.find((v) => v.name === 'a')!
    svc.saveConnector({ id: a.id, name: a.name, providerId: a.providerId, enabled: false })
    expect(svc.connectorViews().find((v) => v.name === 'a')?.enabled).toBe(false)
    svc.deleteConnector(a.id)
    expect(svc.connectorViews()).toHaveLength(1)
    expect(captureServiceError(() => svc.deleteConnector('missing')).code).toBe('E_CONNECTOR_NOT_FOUND')
    svc.dispose()
  })

  it('新建默认启用（选择器可选语义）；编辑更新保留已存 apiKey', () => {
    const svc = makeService(dir)
    svc.saveConnector({ ...SAVE_MINIMAX, name: 'a' })
    const created = svc.connectorViews()[0]!
    expect(created.enabled).toBe(true)
    svc.saveConnector({ id: created.id, name: 'a2', providerId: 'minimax-cn', apiKey: '' })
    expect(svc.connectorViews()[0]?.apiKeyMasked).toBe(maskApiKey('sk-test-1234567890'))
    expect(svc.connectorViews()[0]?.name).toBe('a2')
    svc.dispose()
  })
})

/* ----------------------------- createProviderFetch ----------------------------- */

describe('createProviderFetch（scoped fetch 请求体注入）', () => {
  it('仅目标端点 JSON POST 合并 requestBody；其余请求原样透传', async () => {
    const orig = globalThis.fetch
    const calls: Array<{ url: string; body: string | undefined }> = []
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
      calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : undefined })
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    try {
      const f = createProviderFetch('https://api.minimax.cn/v1', { reasoning_split: true })
      await f('https://api.minimax.cn/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'MiniMax-M3' }) })
      await f('https://api.other.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ a: 1 }) })
      await f('https://api.minimax.cn/v1/other', { method: 'GET' })
      expect(calls).toHaveLength(3)
      expect(JSON.parse(calls[0]!.body ?? '{}')).toEqual({ model: 'MiniMax-M3', reasoning_split: true })
      expect(JSON.parse(calls[1]!.body ?? '{}')).toEqual({ a: 1 })
      expect(calls[2]!.body).toBeUndefined()
    } finally {
      globalThis.fetch = orig
    }
  })
})

/* ----------------------------- IPC 载荷守卫 ----------------------------- */

describe('connector IPC 载荷守卫', () => {
  it('isConnectorSavePayload：正例 + 各字段形态反例', () => {
    expect(isConnectorSavePayload({ name: 'a', providerId: 'minimax-cn' })).toBe(true)
    expect(isConnectorSavePayload({ id: 'x', name: 'a', providerId: 'p', customModels: ['m1', 'm2'], apiKey: 'k', baseUrl: null, enabled: false })).toBe(true)
    expect(isConnectorSavePayload({ id: 1, name: 'a', providerId: 'p' })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: '' })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: 'p', apiKey: 1 })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: 'p', baseUrl: 1 })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: 'p', enabled: 'yes' })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: 'p', customModels: 'm' })).toBe(false)
    expect(isConnectorSavePayload({ name: 'a', providerId: 'p', customModels: [1] })).toBe(false)
    expect(isConnectorSavePayload(null)).toBe(false)
    expect(isConnectorSavePayload('x')).toBe(false)
  })

  it('isConnectorIdPayload：非空字符串通过，空串/缺失/非对象拒绝', () => {
    expect(isConnectorIdPayload({ id: 'x' })).toBe(true)
    expect(isConnectorIdPayload({ id: '' })).toBe(false)
    expect(isConnectorIdPayload({})).toBe(false)
    expect(isConnectorIdPayload(null)).toBe(false)
  })

  it('isChatSendPayload：text + 非空 connectorId/modelId 通过，缺/空任一拒绝', () => {
    expect(isChatSendPayload({ text: 'hi', connectorId: 'c1', modelId: 'm1' })).toBe(true)
    expect(isChatSendPayload({ text: 'hi', connectorId: 'c1' })).toBe(false)
    expect(isChatSendPayload({ text: 'hi', connectorId: '', modelId: 'm1' })).toBe(false)
    expect(isChatSendPayload({ text: 'hi', connectorId: 'c1', modelId: '' })).toBe(false)
    expect(isChatSendPayload({ text: 'hi', connectorId: 'c1', modelId: 1 })).toBe(false)
    expect(isChatSendPayload(null)).toBe(false)
  })
})

/* ----------------------------- 掩码 ----------------------------- */

describe('maskApiKey', () => {
  it('长钥头 2 尾 4；短钥全掩', () => {
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk••••abcd')
    expect(maskApiKey('short')).toBe('••••••••')
  })
})
