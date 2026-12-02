/**
 * 会话标题域（main / renderer 共享，零环境依赖）：
 * - CHAT_THREAD_PLACEHOLDER_TITLE：占位标题（gateway createThread 缺省值的跨包镜像，drift 由壳
 *   vitest 契约测试对比 @anfogame/gateway 导出常量锁定）；
 * - titleFromText：首条用户文本 → 截断标题。
 * 标题落定单点在 main（ChatService run 终态对占位标题改名，重启/切窗/关窗免疫）；
 * renderer 不再自行改名，只在 run-finished 后重拉会话列表收敛显示。
 */

/** 新会话占位标题（SSOT = @anfogame/gateway CHAT_THREAD_PLACEHOLDER_TITLE）。 */
export const CHAT_THREAD_PLACEHOLDER_TITLE = '新会话'

/** 首条消息截断标题（空白折叠后 ≤24 字符原样；超长截断加省略号；空白文本回落占位标题）。 */
export function titleFromText(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length <= 24 ? (compact === '' ? CHAT_THREAD_PLACEHOLDER_TITLE : compact) : `${compact.slice(0, 24)}…`
}
