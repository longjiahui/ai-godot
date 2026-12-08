/**
 * launcher 行投影纯函数测试（零 DOM 模块 row-model + shared/ipc）：
 * rowPhase（启动按钮三态判定）/ tokenMask（掩码展示面）/ companionAddresses（地址组唯一生成点）
 * / isLaunchProjectPayload（app:launch-project 载荷守卫）。
 */

import { describe, expect, it } from 'vitest'
import { companionAddresses, isLaunchProjectPayload, type CompanionRuntimeInfo } from '../src/shared/ipc'
import {
  infoOf,
  rowPhase,
  tokenMask,
  type LauncherRow
} from '../src/renderer/src/launcher/row-model'

function row(overrides: Partial<LauncherRow> = {}): LauncherRow {
  return { path: 'C:/prj/a', meta: null, metaError: null, launching: false, ...overrides }
}

function meta(id: string): NonNullable<LauncherRow['meta']> {
  return { id, name: 'x', description: null, path: 'C:/prj/x', createdAt: '', mcpAuth: 'optional', mcpAuthExplicit: true }
}

function info(projectId: string, overrides: Partial<CompanionRuntimeInfo> = {}): CompanionRuntimeInfo {
  return {
    projectId,
    gateway: 'ready',
    editor: 'ready',
    detail: null,
    windowOpen: false,
    detachOnClose: true,
    addresses: companionAddresses(8100, 9500),
    token: 'abcdef123456',
    mcpAuth: 'optional',
    ...overrides
  }
}

function infosOf(list: CompanionRuntimeInfo[]): Record<string, CompanionRuntimeInfo> {
  const next: Record<string, CompanionRuntimeInfo> = {}
  for (const item of list) next[item.projectId] = item
  return next
}

describe('infoOf（运行信息查找）', () => {
  it('meta.id 命中返回 info；meta 未装载 / 未命中 = null', () => {
    const infos = infosOf([info('p1')])
    expect(infoOf(infos, row({ meta: meta('p1') }))).not.toBeNull()
    expect(infoOf(infos, row())).toBeNull()
    expect(infoOf(infos, row({ meta: meta('p9') }))).toBeNull()
  })
})

describe('rowPhase（启动按钮三态）', () => {
  it('idle：无 launching 且无运行信息（meta 未登记的行恒 idle）', () => {
    const infos = infosOf([])
    expect(rowPhase(infos, row())).toBe('idle')
    expect(rowPhase(infos, row({ meta: meta('p9') }))).toBe('idle')
  })

  it('launching：invoke 在途优先于运行信息（停止后信息未收敛的窗口期仍显启动中）', () => {
    const infos = infosOf([info('p1')])
    expect(rowPhase(infos, row({ launching: true }))).toBe('launching')
    expect(rowPhase(infos, row({ launching: true, meta: meta('p1') }))).toBe('launching')
  })

  it('running：会话存在（任意 mode）即已启动态', () => {
    const infos = infosOf([info('p1', { gateway: 'starting', editor: 'starting' })])
    expect(rowPhase(infos, row({ meta: meta('p1') }))).toBe('running')
  })
})

describe('tokenMask（展示面掩码）', () => {
  it('非空 = 前 6 位省略号；null/空串 = null（「生成中…」渲染由组件承担）', () => {
    expect(tokenMask('abcdef123456')).toBe('abcdef…')
    expect(tokenMask('abc')).toBe('abc…')
    expect(tokenMask(null)).toBeNull()
    expect(tokenMask('')).toBeNull()
  })
})

describe('companionAddresses（地址组唯一生成点）', () => {
  it('loopback 三项：HTTP/WS/MCP（mcp = httpUrl/mcp）', () => {
    expect(companionAddresses(8123, 9555)).toEqual({
      httpUrl: 'http://127.0.0.1:8123',
      wsUrl: 'ws://127.0.0.1:9555',
      mcpUrl: 'http://127.0.0.1:8123/mcp'
    })
  })
})

describe('isLaunchProjectPayload（app:launch-project 载荷守卫）', () => {
  it('合法 {path, mode}；mode 非法/缺 path 拒绝', () => {
    expect(isLaunchProjectPayload({ path: 'C:/prj', mode: 'silent' })).toBe(true)
    expect(isLaunchProjectPayload({ path: 'C:/prj', mode: 'window' })).toBe(true)
    expect(isLaunchProjectPayload({ path: 'C:/prj' })).toBe(false)
    expect(isLaunchProjectPayload({ path: '', mode: 'window' })).toBe(false)
    expect(isLaunchProjectPayload({ path: 'C:/prj', mode: 'other' })).toBe(false)
    expect(isLaunchProjectPayload(null)).toBe(false)
  })
})
