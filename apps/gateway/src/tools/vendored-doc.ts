/**
 * vendored 文档读取单点：sand3d_docs 与 editor_docs 共用的「jail 复核 → 缺失 fail-fast → 读取 → 截断」管线。
 * rel 由调用方映射表产出（非用户可控路径成分），assertInside 仍作单点复核（防 config 指错根 / 符号链接出根）。
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { GatewayError, type ErrorCodeValue } from '../errors'
import { assertInside } from '../fs/jail'

/** 单篇返回上限（字符）：上游最大篇 ~89KB 不触线，防失控文档撑爆上下文。 */
export const DOCS_CAP = 131072

export interface VendoredDoc {
  /** docs 根内相对路径（正斜杠语义） */
  rel: string
  content: string
  truncated: boolean
}

export interface VendoredDocOpts {
  docsRoot: string
  /** docs 根内相对路径（正斜杠语义；调用方映射表产物） */
  rel: string
  /** 篇目缺失时抛出的业务错误码 */
  errorCode: ErrorCodeValue
  /** 错误 message 前缀（如 'godot-ai vendored 文档缺失'） */
  missingLabel: string
  /** 缺失时追加的动态 hint（如 sand3d guides 可选篇目清单） */
  hint?: () => string
}

/** 读取一篇 vendored 文档：缺失抛 GatewayError（fail-fast，不静默返回空）。 */
export function readVendoredDoc(opts: VendoredDocOpts): VendoredDoc {
  const abs = assertInside(opts.docsRoot, path.join(opts.docsRoot, ...opts.rel.split('/')))
  if (!existsSync(abs)) {
    const hint = opts.hint?.() ?? ''
    throw new GatewayError(opts.errorCode, `${opts.missingLabel}: ${opts.rel}.${hint}`)
  }
  const content = readFileSync(abs, 'utf-8')
  const truncated = content.length > DOCS_CAP
  return { rel: opts.rel, content: truncated ? content.slice(0, DOCS_CAP) : content, truncated }
}
