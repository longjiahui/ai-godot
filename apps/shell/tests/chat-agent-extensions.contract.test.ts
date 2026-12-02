/**
 * chat agent 扩展契约测试（drift 防线）：
 * 1) shared MCP 条目 ↔ SDK parseMcpServerRegistration round-trip（三 transport + 注册级字段）；
 * 2) 工具名三层防线：gateway TOOL_NAMES 不含 `__`、load_skill 不与 gateway 冲突、
 *    assertValidServerName 拒绝全部 gateway 名与 load_skill；
 * 3) IPC 载荷守卫形状（判别分支正反例）。
 */
import { parseMcpServerRegistration } from '@cline/sdk'
import { TOOL_NAMES } from '@anfogame/gateway/schema'
import { describe, expect, it } from 'vitest'
import { assertValidServerName, entryToRegistration, registrationToEntry } from '../src/main/chat/mcp-config'
import { LOAD_SKILL_TOOL_NAME } from '../src/main/chat/skills-controller'
import {
  isMcpConfigGetPayload,
  isMcpServerDeletePayload,
  isMcpServerSavePayload,
  type McpServerEntryDto
} from '../src/shared/ipc'

const ENTRIES: McpServerEntryDto[] = [
  { type: 'stdio', command: 'node', args: ['a.js', '--x'], cwd: 'C:\\tmp', env: { FOO: '1' } },
  { type: 'stdio', command: 'bun', disabled: true },
  { type: 'sse', url: 'https://example.com/sse' },
  { type: 'sse', url: 'https://example.com/sse', headers: { Authorization: 'Bearer t' }, timeout: 60 },
  { type: 'streamableHttp', url: 'https://example.com/mcp', headers: { 'X-K': 'v' } }
]

describe('MCP 条目 ↔ SDK 注册 round-trip（SDK 校验 SSOT 直通，扁平形态）', () => {
  it.each(ENTRIES.map((entry) => [entry.type, entry] as const))(
    '%s：SDK parse 接受条目原样且映射恒等',
    (_type, entry) => {
      const reg = entryToRegistration('svc', entry)
      // SDK 直接解析扁平条目（校验 SSOT 直通；timeout 为 Cline settings 键）
      const parsed = parseMcpServerRegistration('svc', entry)
      expect(parsed.transport).toEqual(reg.transport)
      expect(parsed.name).toBe('svc')
      expect(registrationToEntry(parsed)).toEqual(entry)
      expect(registrationToEntry(reg)).toEqual(entry)
    }
  )

  it('disabled 透传注册级字段；timeout（settings 键）→ timeoutSeconds', () => {
    const reg = entryToRegistration('svc', { ...ENTRIES[1]!, timeout: 30 })
    expect(reg.disabled).toBe(true)
    expect(reg.timeoutSeconds).toBe(30)
    expect(registrationToEntry(reg)).toEqual({ ...ENTRIES[1]!, timeout: 30 })
  })
})

describe('工具名三层防线', () => {
  it('gateway TOOL_NAMES 不含 "__"（MCP 工具命名分隔符）', () => {
    expect(TOOL_NAMES.every((n) => !n.includes('__'))).toBe(true)
  })

  it('load_skill 不与 gateway 工具面冲突', () => {
    expect(TOOL_NAMES).not.toContain(LOAD_SKILL_TOOL_NAME)
  })

  it.each([...TOOL_NAMES, LOAD_SKILL_TOOL_NAME])('assertValidServerName 拒绝保留名 %s', (name) => {
    expect(() => assertValidServerName(name)).toThrow()
  })
})

describe('IPC 载荷守卫', () => {
  it('isMcpConfigGetPayload：合法 layer 通过，非法值拒绝', () => {
    expect(isMcpConfigGetPayload({ layer: 'project' })).toBe(true)
    expect(isMcpConfigGetPayload({ layer: 'global' })).toBe(true)
    expect(isMcpConfigGetPayload({ layer: 'nope' })).toBe(false)
    expect(isMcpConfigGetPayload(null)).toBe(false)
    expect(isMcpConfigGetPayload({})).toBe(false)
  })

  it('isMcpServerSavePayload：三 transport 正例 + 缺字段/坏条目反例', () => {
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'stdio', command: 'x' } })).toBe(true)
    expect(
      isMcpServerSavePayload({
        layer: 'global',
        name: 'a',
        entry: { type: 'streamableHttp', url: 'https://x', disabled: false, timeout: 10 }
      })
    ).toBe(true)
    expect(isMcpServerSavePayload({ layer: 'project', name: '', entry: { type: 'stdio', command: 'x' } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'stdio' } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'stdio', command: 'x', timeout: 0 } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'stdio', command: 'x', timeout: 1.5 } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'stdio', command: 'x', disabled: 'yes' } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a', entry: { type: 'sse' } })).toBe(false)
    expect(isMcpServerSavePayload({ layer: 'project', name: 'a' })).toBe(false)
  })

  it('isMcpServerDeletePayload：{layer, name} 正例 + 反例', () => {
    expect(isMcpServerDeletePayload({ layer: 'global', name: 'a' })).toBe(true)
    expect(isMcpServerDeletePayload({ layer: 'x', name: 'a' })).toBe(false)
    expect(isMcpServerDeletePayload({ layer: 'global', name: '' })).toBe(false)
    expect(isMcpServerDeletePayload(undefined)).toBe(false)
  })
})
