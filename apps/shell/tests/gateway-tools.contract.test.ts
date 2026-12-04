/**
 * drift 契约测试（clineSDK.md P0-4）：shell 侧 createTool 定义必须与 gateway
 * 工具契约 SSOT（@anfogame/gateway/schema）零 drift。
 * schema 由 buildGatewayTools 直接引用（by construction），本测试防止未来引入本地复制。
 * gateway 是项目配套（boot 绑定单项目）：工具面无 projectId 入参、无 project_* 工具。
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TOOL_DESCRIPTIONS, TOOL_NAMES, TOOL_SCHEMAS } from '@anfogame/gateway/schema'
import { buildGatewayTools, type GatewayToolExecutor } from '../src/main/chat/gateway-tools'

const stubExecutor: GatewayToolExecutor = async () => {
  throw new Error('stub executor 不应被调用（本测试只验证契约面）')
}

describe('gateway 工具面 drift 契约', () => {
  const tools = buildGatewayTools(stubExecutor)
  const byName = new Map(tools.map((t) => [t.name, t]))

  it('工具名集合与 gateway TOOL_NAMES 精确一致（不多不少）', () => {
    expect([...tools.map((t) => t.name)].sort()).toEqual([...TOOL_NAMES].sort())
  })

  it('工具面不含 project_*（项目管理在壳 manager 页；gateway boot 绑定单项目）', () => {
    expect(TOOL_NAMES.some((n) => n.startsWith('project_'))).toBe(false)
    expect(TOOL_NAMES.every((n) => !n.includes('projectId'))).toBe(true)
  })

  it.each(TOOL_NAMES)('%s：inputSchema 与 gateway schema 的 JSON 形状零 drift', (name) => {
    const tool = byName.get(name)
    expect(tool, `工具 ${name} 缺失`).toBeDefined()
    // SDK createTool 固定剥离 $schema 元数据键（其余形状原样保留，含 additionalProperties:false），
    // 期望值同样剥离后比较——schema 结构面必须逐键一致
    const { $schema: _omitted, ...expected } = z.toJSONSchema(TOOL_SCHEMAS[name])
    expect(tool!.inputSchema).toEqual(expected)
  })

  it.each(TOOL_NAMES)('%s：description 与 gateway 契约一致', (name) => {
    expect(byName.get(name)!.description).toBe(TOOL_DESCRIPTIONS[name])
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

  it('executor 成功 outcome 含合法 image → Cline SDK Form A parts（模型可见图像）', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const tools = buildGatewayTools(async (name) =>
      name === 'snapshot_scene'
        ? { ok: true, data: { path: '.anfogame/snapshots/a.png', image: { data: png, mediaType: 'image/png' } } }
        : { ok: false, errorCode: 'E_X', errorMessage: 'x' }
    )
    const ctx = { agentId: 'test', iteration: 0 }
    const result = (await tools.find((t) => t.name === 'snapshot_scene')!.execute({}, ctx)) as Array<{
      type: string
      text?: string
      data?: string
      mediaType?: string
    }>
    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(2)
    expect(result[0]?.type).toBe('text')
    expect(result[1]).toEqual({ type: 'image', data: png, mediaType: 'image/png' })
    // text 块保持 {output:...} 形状且载荷摘除（防双份 base64 进上下文）
    const textPart = JSON.parse(result[0]?.text ?? '{}') as { output: { image: { data: string } } }
    expect(textPart.output.image.data).not.toBe(png)
    expect(textPart.output.image.data).toContain('image content block')
  })

  it('executor isError 结果不夹图（SDK 对 isError 不做图像提取，夹图整包退化为文本）', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const tools = buildGatewayTools(async () => ({
      ok: false,
      errorCode: 'E_SNAPSHOT_EMPTY',
      errorMessage: '无可渲染内容'
    }))
    const ctx = { agentId: 'test', iteration: 0 }
    const result = (await tools.find((t) => t.name === 'snapshot_asset')!.execute({}, ctx)) as {
      output: unknown
      isError?: boolean
    }
    expect(result.isError).toBe(true)
    expect(Array.isArray(result.output)).toBe(false)
  })
})
