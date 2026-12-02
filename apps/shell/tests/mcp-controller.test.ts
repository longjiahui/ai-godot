/**
 * MCP 控制器单测：真实 InMemoryMcpManager + 注入 fake client factory（进程内假 client，零网络零子进程）。
 * 锁定：per-server 连接隔离（一败其余成）、disabled 完全跳过、ensureConnected 单飞、
 * createMcpTools 工具命名 `{server}__{tool}` 与执行路由、状态面投影（含 invalid 行）、dispose。
 */
import { describe, expect, it } from 'vitest'
import type { McpServerClientFactory, McpServerRegistration, McpToolDescriptor } from '@cline/sdk'
import { McpController } from '../src/main/chat/mcp-controller'

interface FakeServerSpec {
  tools: McpToolDescriptor[]
  failConnect?: boolean
}

const TOOL: McpToolDescriptor = {
  name: 'do_thing',
  description: '做一件事',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
}

/** 假 factory：按 server 名给规格；attempts 记录 connect 调用次数（单飞/跳过断言用）。 */
function fakeFactory(specs: Record<string, FakeServerSpec>, attempts = new Map<string, number>()): McpServerClientFactory {
  return async (registration: McpServerRegistration) => {
    const spec = specs[registration.name] ?? { tools: [] }
    return {
      connect: async () => {
        attempts.set(registration.name, (attempts.get(registration.name) ?? 0) + 1)
        if (spec.failConnect === true) throw new Error(`connect refused: ${registration.name}`)
      },
      disconnect: async () => {},
      listTools: async () => spec.tools,
      callTool: async (request: { name: string; arguments?: Record<string, unknown> }) => ({
        server: registration.name,
        tool: request.name,
        args: request.arguments
      })
    }
  }
}

function stdio(name: string, disabled = false): McpServerRegistration {
  return { name, transport: { type: 'stdio', command: 'fake' }, ...(disabled ? { disabled: true } : {}) }
}

const ctx = { agentId: 'test', iteration: 0 }

describe('McpController（fake factory）', () => {
  it('连接隔离：一 server 失败不影响其余，工具面只含成功者', async () => {
    const controller = new McpController({
      registrations: { ok: stdio('ok'), dead: stdio('dead') },
      sources: { ok: 'project', dead: 'global' },
      invalid: {},
      clientFactory: fakeFactory({
        ok: { tools: [TOOL] },
        dead: { tools: [], failConnect: true }
      })
    })
    await controller.ensureConnected()
    const views = Object.fromEntries(controller.statusViews().map((v) => [v.name, v]))
    expect(views['ok']?.status).toBe('connected')
    expect(views['ok']?.toolCount).toBe(1)
    expect(views['dead']?.status).toBe('error')
    expect(views['dead']?.lastError).toContain('connect refused')
    expect(views['dead']?.source).toBe('global')
    const tools = controller.getTools()
    expect(tools.map((t) => t.name)).toEqual(['ok__do_thing'])
    await controller.dispose()
  })

  it('createMcpTools 产物执行路由到 manager.callTool（server__tool 命名；返回为 callTool 原始结果）', async () => {
    const controller = new McpController({
      registrations: { svc: stdio('svc') },
      sources: { svc: 'project' },
      invalid: {},
      clientFactory: fakeFactory({ svc: { tools: [TOOL] } })
    })
    await controller.ensureConnected()
    const tool = controller.getTools()[0]!
    const result = (await tool.execute({ n: 1 }, ctx)) as { server?: string; tool?: string; args?: unknown }
    expect(tool.name).toBe('svc__do_thing')
    expect(result).toEqual({ server: 'svc', tool: 'do_thing', args: { n: 1 } })
    await controller.dispose()
  })

  it('disabled server 完全跳过（不连接、无工具、状态保持 disconnected）', async () => {
    const attempts = new Map<string, number>()
    const controller = new McpController({
      registrations: { off: stdio('off', true) },
      sources: { off: 'project' },
      invalid: {},
      clientFactory: fakeFactory({ off: { tools: [TOOL] } }, attempts)
    })
    await controller.ensureConnected()
    expect(attempts.get('off')).toBeUndefined()
    const view = controller.statusViews()[0]!
    expect(view.status).toBe('disconnected')
    expect(view.disabled).toBe(true)
    expect(controller.getTools()).toEqual([])
    await controller.dispose()
  })

  it('ensureConnected 单飞：并发调用只触发每 server 一次连接', async () => {
    const attempts = new Map<string, number>()
    const controller = new McpController({
      registrations: { a: stdio('a') },
      sources: { a: 'project' },
      invalid: {},
      clientFactory: fakeFactory({ a: { tools: [] } }, attempts)
    })
    await Promise.all([controller.ensureConnected(), controller.ensureConnected(), controller.ensureConnected()])
    expect(attempts.get('a')).toBe(1)
    // 收敛后再调用 = 已连接短路，不重连
    await controller.ensureConnected()
    expect(attempts.get('a')).toBe(1)
    await controller.dispose()
  })

  it('状态面投影 invalid 行（transportType=invalid + lastError）', () => {
    const controller = new McpController({
      registrations: {},
      sources: { broken: 'project' },
      invalid: { broken: '传输类型不支持: nope' },
      clientFactory: fakeFactory({})
    })
    const view = controller.statusViews()[0]!
    expect(view.name).toBe('broken')
    expect(view.transportType).toBe('invalid')
    expect(view.status).toBe('error')
    expect(view.lastError).toContain('nope')
  })

  it('dispose 收敛（假 client 下不抛）', async () => {
    const controller = new McpController({
      registrations: { a: stdio('a') },
      sources: { a: 'project' },
      invalid: {},
      clientFactory: fakeFactory({ a: { tools: [] } })
    })
    await controller.ensureConnected()
    await expect(controller.dispose()).resolves.toBeUndefined()
  })
})
