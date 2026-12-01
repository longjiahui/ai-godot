/**
 * 契约生成器（SSOT = apps/gateway/openapi.yml + apps/gateway/asyncapi.yml）：
 *   openapi.yml  → src/http/generated/schema.d.ts   （openapi-typescript）
 *   asyncapi.yml → src/godotai/generated/ws-messages.d.ts（@asyncapi/parser 校验 + json-schema-to-typescript 逐消息）
 * 默认写回生成物；`--check` 模式生成到临时目录并与已提交产物逐字节比较（drift 拦截，verify 一并执行）。
 * spec 改动必须与再生成产物同一提交。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const check = process.argv.includes('--check')
const tmp = path.join(repo, 'node_modules', '.contract-tmp')
if (check) rmSync(tmp, { recursive: true, force: true })

function target(rel) {
  return path.join(repo, 'apps', 'gateway', 'src', rel)
}
function tempTarget(rel) {
  if (!check) return target(rel)
  mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
  return path.join(tmp, rel)
}

/* ---------------- OpenAPI：HTTP 面 ---------------- */
function genOpenapi(outFile) {
  const run = spawnSync(
    'pnpm',
    ['exec', 'openapi-typescript', path.join(repo, 'apps', 'gateway', 'openapi.yml'), '-o', outFile],
    { encoding: 'utf-8', shell: true, timeout: 120_000 }
  )
  if (run.status !== 0) {
    console.error('[contract] openapi-typescript 失败：', String(run.stderr ?? run.stdout ?? '').slice(0, 400))
    process.exit(1)
  }
}

/* ---------------- AsyncAPI：WS 拨入面 ---------------- */
async function genWsMessages(outFile) {
  const { Parser } = await import('@asyncapi/parser')
  const { compile } = await import('json-schema-to-typescript')
  const { default: YAML } = await import('yaml')
  const specPath = path.join(repo, 'apps', 'gateway', 'asyncapi.yml')
  const spec = readFileSync(specPath, 'utf-8')

  // 校验（fail-closed：malformed spec 不生成）
  const parser = new Parser()
  const { document, diagnostics } = await parser.parse(spec)
  const errors = (diagnostics ?? []).filter((d) => d.severity === 0)
  if (document === undefined || errors.length > 0) {
    console.error('[contract] asyncapi.yml 校验失败：')
    for (const d of errors) console.error(`  ${d.message} @ ${String(d.path ?? d.location ?? '?')}`)
    process.exit(1)
  }

  // 载荷提取走纯 JSON（parser 模型为属性直出，直接喂生成器会混入非 schema 元属性）
  const raw = YAML.parse(spec)
  const schemaPool = raw.components?.schemas ?? {}
  const messages = raw.components?.messages ?? {}
  const seen = new Set()
  function inline(node) {
    if (node === null || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(inline)
    if (typeof node.$ref === 'string' && schemaPool[node.$ref.slice('#/components/schemas/'.length)] !== undefined) {
      if (seen.has(node.$ref)) return { type: 'object' } // 引用环兜底（本 spec 无环）
      seen.add(node.$ref)
      const resolved = inline(schemaPool[node.$ref.slice('#/components/schemas/'.length)])
      seen.delete(node.$ref)
      return resolved
    }
    const out = {}
    for (const [k, v] of Object.entries(node)) out[k] = inline(v)
    return out
  }

  const chunks = []
  for (const [name, message] of Object.entries(messages)) {
    const payload = inline(message.payload)
    payload.title = name
    const ts = await compile(payload, name, {
      bannerComment: '',
      additionalProperties: false
    })
    chunks.push(`/** WS 消息：${String(message.title ?? name)} */\n${ts.trim()}`)
  }

  const banner =
    '/**\n' +
    ' * This file was auto-generated from apps/gateway/asyncapi.yml（openapi 同款契约管线）。\n' +
    ' * Do not make direct changes to the file.\n' +
    ' */\n\n'
  mkdirSync(path.dirname(outFile), { recursive: true })
  writeFileSync(outFile, banner + chunks.join('\n\n') + '\n', 'utf-8')
}

const committedOpenapi = target('http/generated/schema.d.ts')
const committedWs = target('godotai/generated/ws-messages.d.ts')
await genOpenapi(tempTarget('http/generated/schema.d.ts'))
await genWsMessages(tempTarget('godotai/generated/ws-messages.d.ts'))

if (check) {
  let drift = false
  for (const [committed, fresh, label] of [
    [committedOpenapi, tempTarget('http/generated/schema.d.ts'), 'schema.d.ts（openapi.yml）'],
    [committedWs, tempTarget('godotai/generated/ws-messages.d.ts'), 'ws-messages.d.ts（asyncapi.yml）']
  ]) {
    if (readFileSync(committed, 'utf-8') !== readFileSync(fresh, 'utf-8')) {
      console.error(`[contract:check] DRIFT：${label} 与已提交产物不同步。执行 pnpm contract:gen，并与 spec 改动同一提交。`)
      drift = true
    }
  }
  rmSync(tmp, { recursive: true, force: true })
  process.exit(drift ? 1 : 0)
}
console.log('[contract:gen] 契约产物已更新：schema.d.ts + ws-messages.d.ts')
