/**
 * markdown 渲染管线（SSOT）：markdown-it 渲染 + DOMPurify 白名单消毒。
 * 全工程唯一合法的 v-html 数据源；任何 v-html 必须经由本模块，禁止绕过。
 * （html: false 关闭原始 HTML 透传，DOMPurify 兜底链接协议等残余面。）
 */
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })

/** markdown 文本 → 消毒后 HTML。 */
export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(md.render(text))
}
