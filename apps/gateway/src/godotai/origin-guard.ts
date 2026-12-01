/**
 * 回环 Host/Origin 守卫（承上游 src/godot_ai/transport/origin_guard.py，回环模式逐条对齐）。
 *
 * WS listener 只绑 127.0.0.1，但 loopback ≠ 认证：浏览器可把 attacker.example.com
 * 解析到 127.0.0.1 后对 9500 发起 WebSocket 升级（DNS rebinding），请求携带非回环
 * Host/Origin。守卫在任何升级/路由前拒绝这类请求（HTTP 403，不产生会话）：
 * - Host 必须归一化后 ∈ {127.0.0.1, localhost, [::1]}（可带 :port）；缺失/空即拒绝
 *   （HTTP/1.1 请求必带 Host；Bun Headers 把重复头合并为逗号串 → 合并值必然不再是
 *   纯回环名，重复头走私因此 fail-closed）。
 * - Origin 仅在存在时校验（原生客户端不发）：空串放行；`Origin: null` 拒绝
 *   （沙箱 iframe / file:// 页面的典型绕过形状）；其余须解析为回环 URL。
 * - Sec-Fetch-Site 仅在存在时校验（浏览器才有）：cross-site / same-site 拒绝，
 *   用于拦截 no-cors 子资源探活；原生客户端不发该头，缺失即放行。
 *
 * 上游等价实现：origin_guard.py:62,77,218-282,285-327,395-429（--allow-host 网段
 * 放宽与真实 peer IP 门为 HTTP 面专用；gateway 的 WS 面始终仅回环，不实现放宽）。
 */

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])
const LOOPBACK_ORIGIN_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'ws', 'wss'])
const SEC_FETCH_SITE_FOREIGN: ReadonlySet<string> = new Set(['cross-site', 'same-site'])

/** 去掉尾随 :port、小写、去尾随根点；Bracketed IPv6 保持方括号形式。 */
export function normaliseHost(host: string): string {
  if (host === '') return host
  let withoutPort: string
  if (host.startsWith('[') && host.includes(']')) {
    withoutPort = host.slice(0, host.indexOf(']') + 1)
  } else {
    withoutPort = host.split(':', 2)[0] ?? host
  }
  let normalised = withoutPort.toLowerCase()
  if (normalised.endsWith('.') && !normalised.endsWith('.]')) {
    normalised = normalised.replace(/\.+$/, '')
  }
  return normalised
}

export function isAllowedHost(hostHeader: string | null): boolean {
  if (hostHeader === null) return false
  const host = hostHeader.trim()
  if (host === '') return false
  return LOOPBACK_HOSTNAMES.has(normaliseHost(host))
}

export function isAllowedOrigin(originHeader: string | null): boolean {
  if (originHeader === null) return true
  const value = originHeader.trim()
  if (value === '') return true
  if (value.toLowerCase() === 'null') return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  const scheme = parsed.protocol.slice(0, -1) // URL.protocol 带尾 ':'
  if (!LOOPBACK_ORIGIN_SCHEMES.has(scheme)) return false
  // WHATWG URL 的 hostname 对 IPv6 保留方括号（[::1]），与上游回环名集合直接同形。
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  return LOOPBACK_HOSTNAMES.has(hostname)
}

export function isAllowedSecFetchSite(value: string | null): boolean {
  if (value === null) return true
  return !SEC_FETCH_SITE_FOREIGN.has(value.trim().toLowerCase())
}

/** 三条规则合流评估；任一不过即拒绝（origin_guard.py:285-327 evaluate_loopback 回环子集）。 */
export function evaluateLoopback(input: {
  host: string | null
  origin: string | null
  secFetchSite: string | null
}): boolean {
  return isAllowedHost(input.host) && isAllowedOrigin(input.origin) && isAllowedSecFetchSite(input.secFetchSite)
}
