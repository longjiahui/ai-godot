/**
 * editor_docs 工具测试（默认集）：vendored 文档在仓库内（vendor/godot-ai/docs 进 git），
 * 直接读真实上游文档零成本——枚举全篇可读 + index 清单 + 内容锚点；
 * 缺失（E_EDITOR_DOCS_MISSING）与截断分支以临时夹具覆盖；schema strict 拒绝未知字段。
 * 其余 editor_* 工具（start/stop/status/call）行为在既有 supervisor/协议测试覆盖，此处不重复。
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { GatewayConfig } from '../src/config'
import { openDb, type GatewayDb } from '../src/db/client'
import { ErrorCode } from '../src/errors'
import type { Runtime } from '../src/runtime'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerEditorTools } from '../src/tools/editor'
import { EDITOR_DOCS_TOPIC_SUMMARIES, EDITOR_DOCS_TOPICS } from '../src/tools/schemas'
import { DOCS_CAP } from '../src/tools/vendored-doc'

const dir = mkdtempSync(path.join(tmpdir(), 'anfogame-editor-docs-test-'))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[editor-docs.test] 临时目录清理失败（OS 临时目录兜底）: ${dir}`, e)
  }
})

/** 真实 vendored docs（apps/gateway/tests → 仓库根 3 层向上）。 */
const REAL_DOCS_ROOT = path.resolve(import.meta.dir, '..', '..', '..', 'vendor', 'godot-ai', 'docs')

const DOC_BY_TOPIC: Readonly<Record<Exclude<(typeof EDITOR_DOCS_TOPICS)[number], 'index'>, string>> = {
  tools: 'TOOLS.md',
  'tool-surface': 'tool-surface.md',
  testing: 'testing.md',
  'animation-recipes': 'animation-recipes.md',
  shader: 'shader-authoring.md',
  'visual-shader': 'visual-shader-authoring.md'
}

function makeCtx(docsRoot: string): { ctx: ToolContext; db: GatewayDb } {
  const db = openDb(path.join(dir, `t${Math.random().toString(36).slice(2)}.db`))
  // 局部 cfg 注入（同 sand3d.test.ts 风格）：editor_docs 只消费 vendorDocsDir
  const cfg = { vendorDocsDir: docsRoot } as GatewayConfig
  return {
    ctx: { cfg, db, sessionId: null, source: 'http' as const, unauthenticated: false, activeProject: { id: 'p1', path: dir } },
    db
  }
}

function makeRegistry(): ToolRegistry {
  const reg = new ToolRegistry()
  // editor_start/stop/status/call 在本文件不被调用，runtime 以空壳注入（仅类型面）
  registerEditorTools(reg, { supervisor: {} } as unknown as Runtime)
  return reg
}

describe('editor_docs（真实 vendored 文档）', () => {
  const reg = makeRegistry()

  it('枚举全篇可读：content 非空、path 正确、不触截断', async () => {
    const { ctx, db } = makeCtx(REAL_DOCS_ROOT)
    for (const topic of Object.keys(DOC_BY_TOPIC)) {
      const rec = await reg.execute(ctx, 'editor_docs', { topic })
      expect(rec.ok, `topic=${topic} 应可读`).toBe(true)
      const data = rec.data as { topic: string; path: string; content: string; truncated: boolean }
      expect(data.topic).toBe(topic)
      expect(data.path).toBe(DOC_BY_TOPIC[topic as keyof typeof DOC_BY_TOPIC])
      expect(data.content.length, `topic=${topic} 内容非空`).toBeGreaterThan(0)
      expect(data.truncated).toBe(false)
    }
    db.close()
  })

  it('tools 篇内容锚点（上游全命令清单权威参考）', async () => {
    const { ctx, db } = makeCtx(REAL_DOCS_ROOT)
    const rec = await reg.execute(ctx, 'editor_docs', { topic: 'tools' })
    const data = rec.data as { content: string }
    expect(data.content).toContain('# Available Tools')
    db.close()
  })

  it('topic=index 返回静态清单（篇目与 summaries 表一致）', async () => {
    const { ctx, db } = makeCtx(REAL_DOCS_ROOT)
    const rec = await reg.execute(ctx, 'editor_docs', { topic: 'index' })
    expect(rec.ok).toBe(true)
    const data = rec.data as { topic: string; topics: { topic: string; summary: string }[] }
    expect(data.topic).toBe('index')
    const expected = EDITOR_DOCS_TOPICS.filter((t) => t !== 'index')
    expect(data.topics.map((t) => t.topic)).toEqual([...expected])
    for (const entry of data.topics) {
      expect(entry.summary).toBe(EDITOR_DOCS_TOPIC_SUMMARIES[entry.topic as keyof typeof EDITOR_DOCS_TOPIC_SUMMARIES])
    }
    db.close()
  })
})

describe('editor_docs（临时夹具：缺失与截断）', () => {
  it('文档根缺失篇目 → E_EDITOR_DOCS_MISSING（message 带路径，无静默空返回）', async () => {
    const emptyRoot = path.join(dir, 'docs-empty')
    mkdirSync(emptyRoot, { recursive: true })
    const reg = makeRegistry()
    const { ctx, db } = makeCtx(emptyRoot)
    const rec = await reg.execute(ctx, 'editor_docs', { topic: 'tools' })
    expect(rec.ok).toBe(false)
    expect(rec.errorCode).toBe(ErrorCode.EditorDocsMissing)
    expect(rec.errorMessage).toContain('godot-ai vendored 文档缺失')
    expect(rec.errorMessage).toContain('TOOLS.md')
    db.close()
  })

  it('超长篇目截断：content = DOCS_CAP 且 truncated=true', async () => {
    const root = path.join(dir, 'docs-cap')
    mkdirSync(root, { recursive: true })
    writeFileSync(path.join(root, 'testing.md'), 'x'.repeat(DOCS_CAP + 1), 'utf-8')
    const reg = makeRegistry()
    const { ctx, db } = makeCtx(root)
    const rec = await reg.execute(ctx, 'editor_docs', { topic: 'testing' })
    expect(rec.ok).toBe(true)
    const data = rec.data as { content: string; truncated: boolean }
    expect(data.truncated).toBe(true)
    expect(data.content.length).toBe(DOCS_CAP)
    db.close()
  })
})

describe('editor_docs schema（strict）', () => {
  it('未知字段拒绝 E_BAD_REQUEST；非法 topic 拒绝', async () => {
    const reg = makeRegistry()
    const { ctx, db } = makeCtx(REAL_DOCS_ROOT)
    const unknown = await reg.execute(ctx, 'editor_docs', { topic: 'tools', extra: 1 })
    expect(unknown.errorCode).toBe(ErrorCode.BadRequest)
    const badTopic = await reg.execute(ctx, 'editor_docs', { topic: 'plugin-architecture' })
    expect(badTopic.errorCode).toBe(ErrorCode.BadRequest)
    db.close()
  })
})
