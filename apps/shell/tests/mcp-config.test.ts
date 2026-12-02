/**
 * MCP 配置装载/合并/写回单测（临时目录，跑完必清理）。
 * 锁定：缺文件=空常态、文件级损坏 fail-fast（E_CHAT_MCP_CONFIG）、条目级隔离、
 * 两层同名项目覆盖、写回 round-trip（原子替换）、保存名三层防线（字符集/__/保留名）。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertValidServerName,
  effectiveInvalid,
  effectiveSources,
  entryToRegistration,
  loadLayerConfig,
  mcpConfigPath,
  mergeLayerConfigs,
  readLayerEntries,
  registrationToEntry,
  writeLayerConfig
} from '../src/main/chat/mcp-config'
import { ServiceError } from '../src/main/errors'
import type { McpServerEntryDto } from '../src/shared/ipc'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'anfogame-mcp-config-'))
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

function writeJson(rel: string, content: string): string {
  const filePath = path.join(dir, rel)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

const STDIO_ENTRY: McpServerEntryDto = { type: 'stdio', command: 'node', args: ['srv.js'] }
const HTTP_ENTRY: McpServerEntryDto = { type: 'streamableHttp', url: 'https://example.com/mcp' }

describe('loadLayerConfig（装载与错误语义）', () => {
  it('文件不存在 = 未配置（空，常态）', () => {
    const layer = loadLayerConfig(path.join(dir, 'mcp.json'))
    expect(layer.registrations).toEqual({})
    expect(layer.invalid).toEqual({})
  })

  it('合法配置逐条解析为 SDK 注册对象', () => {
    const filePath = writeJson(
      'mcp.json',
      JSON.stringify({ mcpServers: { local: STDIO_ENTRY, remote: HTTP_ENTRY } })
    )
    const layer = loadLayerConfig(filePath)
    expect(layer.invalid).toEqual({})
    expect(layer.registrations['local']?.transport.type).toBe('stdio')
    expect(layer.registrations['remote']?.transport.type).toBe('streamableHttp')
    expect(layer.registrations['remote']?.name).toBe('remote')
  })

  it('缺 mcpServers 键 = 空（合法）', () => {
    const layer = loadLayerConfig(writeJson('mcp.json', '{}'))
    expect(layer.registrations).toEqual({})
    expect(layer.invalid).toEqual({})
  })

  it('坏 JSON fail-fast E_CHAT_MCP_CONFIG（message 带文件路径）', () => {
    const filePath = writeJson('mcp.json', '{ broken')
    const e = captureServiceError(() => loadLayerConfig(filePath))
    expect(e.code).toBe('E_CHAT_MCP_CONFIG')
    expect(e.message).toContain(filePath)
  })

  it('顶层非对象 / mcpServers 非对象 fail-fast', () => {
    expect(captureServiceError(() => loadLayerConfig(writeJson('a.json', '[1]'))).code).toBe('E_CHAT_MCP_CONFIG')
    expect(captureServiceError(() => loadLayerConfig(writeJson('b.json', '{"mcpServers": 3}'))).code).toBe(
      'E_CHAT_MCP_CONFIG'
    )
  })

  it('坏条目隔离进 invalid，其余条目照常装载', () => {
    const filePath = writeJson(
      'mcp.json',
      JSON.stringify({ mcpServers: { good: STDIO_ENTRY, bad: { type: 'nope' } } })
    )
    const layer = loadLayerConfig(filePath)
    expect(layer.registrations['good']).toBeDefined()
    expect(typeof layer.invalid['bad']).toBe('string')
    expect(layer.registrations['bad']).toBeUndefined()
  })
})

describe('两层合并（同名项目覆盖全局）', () => {
  it('合法条目：同名项目胜出，来源标记正确', () => {
    const globalLayer = loadLayerConfig(
      writeJson('global/mcp.json', JSON.stringify({ mcpServers: { shared: STDIO_ENTRY, gOnly: HTTP_ENTRY } }))
    )
    const projectLayer = loadLayerConfig(
      writeJson('project/mcp.json', JSON.stringify({ mcpServers: { shared: HTTP_ENTRY, pOnly: STDIO_ENTRY } }))
    )
    const merged = mergeLayerConfigs(globalLayer, projectLayer)
    expect(merged['shared']?.transport.type).toBe('streamableHttp')
    expect(Object.keys(merged).sort()).toEqual(['gOnly', 'pOnly', 'shared'])
    const sources = effectiveSources(globalLayer, projectLayer)
    expect(sources['shared']).toBe('project')
    expect(sources['gOnly']).toBe('global')
    expect(sources['pOnly']).toBe('project')
  })

  it('坏条目被合法同名条目覆盖时从有效面消失', () => {
    const globalLayer = loadLayerConfig(writeJson('g.json', JSON.stringify({ mcpServers: { x: { type: 'nope' } } })))
    const projectLayer = loadLayerConfig(writeJson('p.json', JSON.stringify({ mcpServers: { x: STDIO_ENTRY } })))
    const invalid = effectiveInvalid(globalLayer, projectLayer)
    expect(invalid['x']).toBeUndefined()
    const sources = effectiveSources(globalLayer, projectLayer)
    expect(sources['x']).toBe('project')
  })

  it('无合法覆盖的坏条目保留并带来源', () => {
    const globalLayer = loadLayerConfig(writeJson('g.json', '{}'))
    const projectLayer = loadLayerConfig(writeJson('p.json', JSON.stringify({ mcpServers: { x: { type: 'nope' } } })))
    expect(typeof effectiveInvalid(globalLayer, projectLayer)['x']).toBe('string')
    expect(effectiveSources(globalLayer, projectLayer)['x']).toBe('project')
  })
})

describe('写回 round-trip（原子替换 + 编辑数据源）', () => {
  it('write 后 read 相等；深层目录自动创建；不再有 .tmp 残留', () => {
    const filePath = mcpConfigPath('project', path.join(dir, 'proj'), path.join(dir, 'home'))
    const entries: Record<string, McpServerEntryDto> = { local: STDIO_ENTRY, remote: { ...HTTP_ENTRY, disabled: true } }
    writeLayerConfig(filePath, entries)
    expect(existsSync(filePath)).toBe(true)
    expect(existsSync(`${filePath}.tmp`)).toBe(false)
    expect(readLayerEntries(filePath)).toEqual(entries)
  })

  it('文件内容为人类可读 JSON（mcpServers 键 + 缩进）', () => {
    const filePath = path.join(dir, 'mcp.json')
    writeLayerConfig(filePath, { local: STDIO_ENTRY })
    const raw = readFileSync(filePath, 'utf8')
    expect(raw.startsWith('{\n  "mcpServers"')).toBe(true)
    expect(raw.endsWith('\n')).toBe(true)
  })
})

describe('条目 ↔ SDK 注册映射（扁平形态，timeout → timeoutSeconds）', () => {
  it('entryToRegistration 携带注册级字段（disabled/timeout→timeoutSeconds）', () => {
    const reg = entryToRegistration('svc', { ...STDIO_ENTRY, disabled: true, timeout: 20 })
    expect(reg.disabled).toBe(true)
    expect(reg.timeoutSeconds).toBe(20)
    expect(registrationToEntry(reg)).toEqual({ ...STDIO_ENTRY, disabled: true, timeout: 20 })
  })

  it('最小条目 round-trip 不产生多余键', () => {
    const reg = entryToRegistration('svc', { type: 'sse', url: 'https://x/sse' })
    expect('disabled' in reg).toBe(false)
    expect('timeoutSeconds' in reg).toBe(false)
    expect(registrationToEntry(reg)).toEqual({ type: 'sse', url: 'https://x/sse' })
  })
})

describe('assertValidServerName（保存名三层防线）', () => {
  it.each(['a__b', 'editor_start', 'test_run', 'editor_call', 'load_skill', '../evil', '', 'a b', '工具'])(
    '拒绝非法/冲突名 %s',
    (name) => {
      expect(captureServiceError(() => assertValidServerName(name)).code).toBe('E_CHAT_MCP_CONFIG')
    }
  )
  it('接受常规名', () => {
    expect(() => assertValidServerName('context7')).not.toThrow()
    expect(() => assertValidServerName('godot-docs.cn')).not.toThrow()
  })
})
