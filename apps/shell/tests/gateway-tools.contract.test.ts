/**
 * drift 契约测试（clineSDK.md P0-4）：shell 侧 createTool 定义必须与 gateway
 * 工具契约 SSOT（@anfogame/gateway/schema）零 drift。
 * agent 面 schema = SSOT schema 剥掉项目作用域工具（editor_start/test_run）的 projectId
 * 入参（projectId 由 ChatService 按会话绑定项目注入，模型无需感知）——本测试锁定该派生关系，
 * 防止未来引入本地复制。
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TOOL_DESCRIPTIONS, TOOL_NAMES, TOOL_SCHEMAS } from '@anfogame/gateway/schema'
import { buildGatewayTools, type GatewayToolExecutor } from '../src/main/chat/gateway-tools'

const stubExecutor: GatewayToolExecutor = async () => {
  throw new Error('stub executor 不应被调用（本测试只验证契约面）')
}

/** 项目作用域工具（SSOT 侧锚点：与 gateway-tools 的注入面一致，漂移由本清单锁定）。 */
const PROJECT_SCOPED = new Set<string>(['editor_start', 'test_run'])

/** 期望的 agent 面 schema：SSOT schema 派生（作用域工具剥 projectId），非本地复制。 */
function expectedSchema(name: (typeof TOOL_NAMES)[number]): z.ZodType {
  const schema = TOOL_SCHEMAS[name]
  if (PROJECT_SCOPED.has(name) && schema instanceof z.ZodObject && 'projectId' in schema.shape) {
    return schema.omit({ projectId: true })
  }
  return schema
}

describe('gateway 工具面 drift 契约', () => {
  const tools = buildGatewayTools(stubExecutor)
  const byName = new Map(tools.map((t) => [t.name, t]))

  it('工具名集合与 gateway TOOL_NAMES 精确一致（不多不少）', () => {
    expect([...tools.map((t) => t.name)].sort()).toEqual([...TOOL_NAMES].sort())
  })

  it('工具面不含 project_*（项目管理已收敛壳专用 /projects HTTP 面）', () => {
    expect(TOOL_NAMES.some((n) => n.startsWith('project_'))).toBe(false)
  })

  it.each(TOOL_NAMES)('%s：inputSchema 与 SSOT 派生的 agent 面形状零 drift', (name) => {
    const tool = byName.get(name)
    expect(tool, `工具 ${name} 缺失`).toBeDefined()
    // SDK createTool 固定剥离 $schema 元数据键（其余形状原样保留，含 additionalProperties:false），
    // 期望值同样剥离后比较——schema 结构面必须逐键一致
    const { $schema: _omitted, ...expected } = z.toJSONSchema(expectedSchema(name))
    expect(tool!.inputSchema).toEqual(expected)
  })

  it.each(TOOL_NAMES)('%s：description 与 gateway 契约一致', (name) => {
    expect(byName.get(name)!.description).toBe(TOOL_DESCRIPTIONS[name])
  })

  it('项目作用域工具：SSOT 仍含 projectId（剥离只发生在 agent 面）', () => {
    for (const name of PROJECT_SCOPED) {
      const schema = TOOL_SCHEMAS[name as (typeof TOOL_NAMES)[number]]
      expect(schema instanceof z.ZodObject && 'projectId' in schema.shape, `${name} 应含 projectId 入参`).toBe(true)
    }
  })

  it('executor 结构化 outcome → isError 工具结果（成功透传 / 失败带 code+message）', async () => {
    const okData = { passed: 1, failed: 0 }
    const tools = buildGatewayTools(async (name) =>
      name === 'test_run' ? { ok: true, data: okData } : { ok: false, errorCode: 'E_X', errorMessage: '坏了对吧' }
    )
    const ctx = { agentId: 'test', iteration: 0 }
    const okResult = (await tools.find((t) => t.name === 'test_run')!.execute({}, ctx)) as { output: unknown; isError?: boolean }
    expect(okResult.isError).toBeUndefined()
    expect(okResult.output).toEqual(okData)

    const errResult = (await tools.find((t) => t.name === 'editor_start')!.execute({}, ctx)) as {
      output: { code: string; message: string }
      isError?: boolean
    }
    expect(errResult.isError).toBe(true)
    expect(errResult.output).toEqual({ code: 'E_X', message: '坏了对吧' })
  })

  it('withProjectScope：作用域工具回填会话绑定项目（显式入参优先；非作用域透传；null 不回填）', async () => {
    const { withProjectScope } = await import('../src/main/chat/gateway-tools')
    expect(withProjectScope('editor_start', {}, 'p1')).toEqual({ projectId: 'p1' })
    expect(withProjectScope('test_run', { projectId: 'p0' }, 'p1')).toEqual({ projectId: 'p0' })
    expect(withProjectScope('editor_call', {}, 'p1')).toEqual({})
    expect(withProjectScope('editor_start', {}, null)).toEqual({})
    expect(withProjectScope('test_run', { testScript: 'res://tests/t.gd' }, 'p1')).toEqual({
      testScript: 'res://tests/t.gd',
      projectId: 'p1'
    })
  })
})
