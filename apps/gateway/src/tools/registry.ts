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

/** 每次工具调用的运行时上下文（连接级 session 由入口创建；选中态为调用时快照）。 */
export interface ToolContext {
  cfg: GatewayConfig
  db: GatewayDb
  sessionId: string | null
  /** 来源驾驶者（审计/ session.source 用） */
  source: 'mcp-stdio' | 'http'
  /** gateway 全局选中项目（壳经 /selected-project 推送；null = 未选中）。projectId 缺省解析的事实源 */
  selectedProjectId: string | null
}

export interface ToolDef {
  name: string
  description: string
  inputSchema: ZodType
  run(ctx: ToolContext, args: unknown): Promise<unknown>
  /**
   * 从（已通过 schema 校验的）入参解析工具目标项目 id，用于成功后的 session 项目绑定；
   * 缺省取显式 projectId 字段。projectId 走「缺省=选中项目」的工具（editor_start/test_run）
   * 必须提供，否则缺省路径的记账归属丢失。
   */
  projectIdFrom?: (args: unknown, ctx: ToolContext) => string | null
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
      // 项目绑定解析在 execute 内完成（def/args/ctx 都在作用域），record 只负责落账
      const bindProjectId = def.projectIdFrom !== undefined ? def.projectIdFrom(args, ctx) : extractProjectId(args)
      this.record(ctx, name, rawArgs, started, { ok: true, resultJson: JSON.stringify(data ?? null) }, bindProjectId)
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
      | { ok: false; errorCode: string; errorMessage: string },
    bindProjectId: string | null = null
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
        durationMs: Date.now() - started
      })
      if (ctx.sessionId !== null && outcome.ok) {
        // 项目级工具成功后把 session 绑到首个项目（记账归属，PLAN 机制 5）；
        // 绑定失败同样不阻断工具结果（旁路设计）
        if (bindProjectId !== null) bindSessionProject(ctx.db, ctx.sessionId, bindProjectId)
      }
    } catch (e) {
      // 审计写失败不阻断工具结果，但必须留痕（旁路设计，承前代 M1 教训）
      logger.error('audit write failed', { tool: name, error: String(e) })
    }
  }
}

function extractProjectId(args: unknown): string | null {
  if (typeof args === 'object' && args !== null && 'projectId' in args) {
    const v = (args as Record<string, unknown>)['projectId']
    if (typeof v === 'string' && v !== '') return v
  }
  return null
}
