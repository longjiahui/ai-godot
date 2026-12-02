/**
 * 会话标题域契约测试：跨包常量 drift 锁 + titleFromText 截断规则。
 * SSOT = @anfogame/gateway CHAT_THREAD_PLACEHOLDER_TITLE（createThread 缺省值）；
 * 壳侧 shared/title.ts 持有零依赖镜像（renderer 不打包 gateway），两值漂移在此测试红。
 */

import { describe, expect, it } from 'vitest'
import { CHAT_THREAD_PLACEHOLDER_TITLE as GATEWAY_PLACEHOLDER_TITLE } from '@anfogame/gateway/api'
import { CHAT_THREAD_PLACEHOLDER_TITLE, titleFromText } from '../src/shared/title'

describe('CHAT_THREAD_PLACEHOLDER_TITLE（跨包镜像 drift 锁）', () => {
  it('壳侧镜像与 gateway SSOT 同值', () => {
    expect(CHAT_THREAD_PLACEHOLDER_TITLE).toBe(GATEWAY_PLACEHOLDER_TITLE)
  })
})

describe('titleFromText（首条用户文本 → 截断标题）', () => {
  it('≤24 字符原样保留', () => {
    expect(titleFromText('验证链路消息')).toBe('验证链路消息')
    expect(titleFromText('a'.repeat(24))).toBe('a'.repeat(24))
  })

  it('超长截断为 24 字符 + 省略号', () => {
    expect(titleFromText('b'.repeat(25))).toBe(`${'b'.repeat(24)}…`)
  })

  it('空白折叠为单空格并去首尾', () => {
    expect(titleFromText('  做  一个\n游戏  ')).toBe('做 一个 游戏')
  })

  it('空白文本回落占位标题', () => {
    expect(titleFromText('   ')).toBe(CHAT_THREAD_PLACEHOLDER_TITLE)
  })
})
