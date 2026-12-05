/**
 * MCP 面鉴权模式解析测试（壳侧单点 = main/mcp-auth.ts）：
 * 优先级 = project.json 显式值 > env ANFOGAME_GATEWAY_MCP_AUTH > 内置默认（免鉴权）；
 * env 非法值 fail-fast（不静默回落默认）。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_MCP_AUTH, MCP_AUTH_ENV, envMcpAuth, resolveMcpAuth } from '../src/main/mcp-auth'

describe('MCP 鉴权模式解析（main/mcp-auth.ts）', () => {
  it('内置默认 = 免鉴权（未显式设置且无 env）', () => {
    expect(DEFAULT_MCP_AUTH).toBe('optional')
    expect(resolveMcpAuth(null, {})).toBe('optional')
  })

  it('project.json 显式值优先于 env（项目级设置覆盖全局默认）', () => {
    expect(resolveMcpAuth('required', { [MCP_AUTH_ENV]: 'optional' })).toBe('required')
    expect(resolveMcpAuth('optional', { [MCP_AUTH_ENV]: 'required' })).toBe('optional')
  })

  it('env 生效：required/optional；未设与空串 = 未设置（回落内置默认）', () => {
    expect(envMcpAuth({})).toBeNull()
    expect(envMcpAuth({ [MCP_AUTH_ENV]: '' })).toBeNull()
    expect(envMcpAuth({ [MCP_AUTH_ENV]: 'required' })).toBe('required')
    expect(resolveMcpAuth(null, { [MCP_AUTH_ENV]: 'required' })).toBe('required')
  })

  it('env 非法值 fail-fast（结构化错误，不静默回落默认）', () => {
    expect(() => envMcpAuth({ [MCP_AUTH_ENV]: 'maybe' })).toThrowError(/ANFOGAME_GATEWAY_MCP_AUTH/)
  })
})
