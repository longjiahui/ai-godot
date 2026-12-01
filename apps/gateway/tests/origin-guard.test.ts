import { describe, expect, it } from 'bun:test'
import { evaluateLoopback, isAllowedHost, isAllowedOrigin, isAllowedSecFetchSite, normaliseHost } from '../src/godotai/origin-guard'

describe('回环 origin guard（DNS rebinding 防护，承上游 origin_guard.py 回环子集）', () => {
  it('Host：仅接受回环名（可带端口、大小写、尾随根点）', () => {
    expect(isAllowedHost('127.0.0.1:9500')).toBe(true)
    expect(isAllowedHost('localhost:8000')).toBe(true)
    expect(isAllowedHost('LOCALHOST')).toBe(true)
    expect(isAllowedHost('127.0.0.1.')).toBe(true)
    expect(isAllowedHost('[::1]:9500')).toBe(true)
    expect(isAllowedHost('attacker.example.com')).toBe(false)
    expect(isAllowedHost('127.0.0.2')).toBe(false)
    expect(isAllowedHost('')).toBe(false)
    expect(isAllowedHost(null)).toBe(false)
  })

  it('normaliseHost：去端口、小写、去尾随根点、保留 IPv6 方括号', () => {
    expect(normaliseHost('127.0.0.1:9500')).toBe('127.0.0.1')
    expect(normaliseHost('Example.COM.')).toBe('example.com')
    expect(normaliseHost('[::1]:9500')).toBe('[::1]')
  })

  it('Origin：缺失放行（原生客户端不发）；`null` 拒绝；非回环 URL 拒绝', () => {
    expect(isAllowedOrigin(null)).toBe(true)
    expect(isAllowedOrigin('')).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:8000')).toBe(true)
    expect(isAllowedOrigin('http://localhost')).toBe(true)
    expect(isAllowedOrigin('null')).toBe(false) // 沙箱 iframe / file:// 绕过形状
    expect(isAllowedOrigin('http://attacker.example.com')).toBe(false)
    expect(isAllowedOrigin('ftp://127.0.0.1')).toBe(false)
    expect(isAllowedOrigin('not a url')).toBe(false)
  })

  it('Sec-Fetch-Site：仅浏览器发送；cross-site/same-site 拒绝，缺失/同源放行', () => {
    expect(isAllowedSecFetchSite(null)).toBe(true)
    expect(isAllowedSecFetchSite('same-origin')).toBe(true)
    expect(isAllowedSecFetchSite('cross-site')).toBe(false)
    expect(isAllowedSecFetchSite('same-site')).toBe(false)
  })

  it('evaluateLoopback：合流评估，任一不过即拒绝', () => {
    expect(evaluateLoopback({ host: '127.0.0.1:9500', origin: null, secFetchSite: null })).toBe(true)
    expect(evaluateLoopback({ host: 'attacker.example.com', origin: null, secFetchSite: null })).toBe(false)
    expect(evaluateLoopback({ host: '127.0.0.1:9500', origin: 'null', secFetchSite: null })).toBe(false)
    expect(evaluateLoopback({ host: '127.0.0.1:9500', origin: null, secFetchSite: 'cross-site' })).toBe(false)
  })
})
