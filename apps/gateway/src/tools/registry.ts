/**
 * 工具注册表：gateway 聚合工具面的 SSOT。
 * MCP stdio 与 HTTP 两个驾驶者入口共用同一注册表；审计在此统一记账（只记录不拦截）。
 */

import { z, type ZodType } from 'zod'
import type { GatewayConfig } from '../config'
import type { GatewayDb } from '../db/client'
import { bindSessionProject, recordCall } from '../db/repos'
import { describeError } from '../errors'
import { logger } from '../logger'

const ARGS_CAP = 4096
const RESULT_CAP = 8192

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + `…（截断）` : text
}

/** 每次工具调用的运行时上下文（连接级 session 由入口创建；boot 绑定项目随上下文携带）。 */
export interface ToolContext {
  cfg: GatewayConfig
  db: GatewayDb
  sessionId: string | null
  /** 来源驾驶者（审计/ session.source 用） */
  source: 'mcp-stdio' | 'mcp-http' | 'http'
  /** 本次调用未带凭证（仅 /mcp 免鉴权模式可能为 true）→ 审计标注 unauthenticated */
  unauthenticated: boolean
  /** boot 绑定项目（gateway 单项目实例；全部工具作用于它，session 记账绑定它） */
  activeProject: { id: string; path: string }
}

export interface ToolDef {
  name: string
  description: string
  inputSchema: ZodType
  run(ctx: ToolContext, args: unknown): Promise<unknown>
}

export interface ToolCallRecord {
  tool: string
  ok: boolean
  data?: unknown
  errorCode?: string
  errorMessage?: string
  durationMs: number
}

export interface ToolSchemaJson {
  type: 'object'
  properties?: Record<string, unknown>
  required?: string[]
  [k: string]: unknown
}

export interface ToolListing {
  name: string
  description: string
  inputSchema: ToolSchemaJson
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDef>()

  register(def: ToolDef): void {
    if (this.tools.has(def.name)) {
      throw new Error(`工具重名: ${def.name}`)
    }
    this.tools.set(def.name, def)
  }

  list(): ToolListing[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.inputSchema, { io: 'input' }) as unknown as ToolSchemaJson
    }))
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }

  /** 统一入口：schema 校验 → 执行 → 审计记账 → 结构化错误上抛（不静默）。 */
  async execute(ctx: ToolContext, name: string, rawArgs: unknown): Promise<ToolCallRecord> {
    const def = this.tools.get(name)
    const started = Date.now()
    if (!def) {
      return this.missAndRecord(ctx, name, started)
    }

    let args: unknown
    try {
      args = def.inputSchema.parse(rawArgs ?? {})
    } catch (e) {
      const message = `参数校验失败: ${e instanceof Error ? e.message : String(e)}`
      this.record(ctx, name, rawArgs, started, { ok: false, errorCode: 'E_BAD_REQUEST', errorMessage: message })
      return { tool: name, ok: false, errorCode: 'E_BAD_REQUEST', errorMessage: message, durationMs: Date.now() - started }
    }

    try {
      const data = await def.run(ctx, args)
      this.record(ctx, name, rawArgs, started, { ok: true, resultJson: JSON.stringify(data ?? null) })
      return { tool: name, ok: true, data, durationMs: Date.now() - started }
    } catch (e) {
      const { code, message } = describeError(e)
      logger.error(`tool ${name} failed`, { code, message })
      this.record(ctx, name, args, started, { ok: false, errorCode: code, errorMessage: message })
      return { tool: name, ok: false, errorCode: code, errorMessage: message, durationMs: Date.now() - started }
    }
  }

  private missAndRecord(ctx: ToolContext, name: string, started: number): ToolCallRecord {
    const message = `未知工具: ${name}`
    this.record(ctx, name, null, started, { ok: false, errorCode: 'E_BAD_REQUEST', errorMessage: message })
    return { tool: name, ok: false, errorCode: 'E_BAD_REQUEST', errorMessage: message, durationMs: Date.now() - started }
  }

  /** 审计记账 + session 项目绑定：只记录不拦截（写失败留痕，不阻断工具结果）。 */
  private record(
    ctx: ToolContext,
    name: string,
    rawArgs: unknown,
    started: number,
    outcome:
      | { ok: true; resultJson: string }
      | { ok: false; errorCode: string; errorMessage: string }
  ): void {
    try {
      recordCall(ctx.db, {
        sessionId: ctx.sessionId,
        tool: name,
        argsJson: cap(JSON.stringify(rawArgs ?? null), ARGS_CAP),
        resultJson: outcome.ok ? cap(outcome.resultJson, RESULT_CAP) : null,
        ok: outcome.ok,
        errorCode: outcome.ok ? null : outcome.errorCode,
        errorMessage: outcome.ok ? null : outcome.errorMessage,
        durationMs: Date.now() - started,
        unauthenticated: ctx.unauthenticated
      })
      if (ctx.sessionId !== null && outcome.ok) {
        // gateway 单项目绑定：成功的工具调用记账归属 boot 项目（PLAN 机制 5）；
        // 绑定失败同样不阻断工具结果（旁路设计）
        if (ctx.activeProject.id !== '') bindSessionProject(ctx.db, ctx.sessionId, ctx.activeProject.id)
      }
    } catch (e) {
      // 审计写失败不阻断工具结果，但必须留痕（旁路设计，承前代 M1 教训）
      logger.error('audit write failed', { tool: name, error: String(e) })
    }
  }
}
