import { describe, expect, test } from 'bun:test'
import { patchUnfocusedImport } from '../src/editor/supervisor'

const KEY = 'interface/editor/behavior/import_resources_when_unfocused'

/** 真机 editor_settings-4.7.tres 形状（节选，含其他键与顺序）。 */
const REAL_LIKE = [
  '[gd_resource type="EditorSettings" format=3]',
  '',
  '[resource]',
  'resource_local_to_scene = false',
  'resource_name = ""',
  'interface/editor/timers/unfocused_low_processor_mode_sleep_usec = 100000',
  `${KEY} = true`,
  'interface/editor/display/vsync_mode = 1',
  ''
].join('\n')

describe('patchUnfocusedImport（headless 失焦轮询刷屏根因开关）', () => {
  test('已有键 true → 置 false，其余行原样保留', () => {
    const out = patchUnfocusedImport(REAL_LIKE)
    expect(out).toContain(`${KEY} = false`)
    expect(out).not.toContain(`${KEY} = true`)
    expect(out).toContain('interface/editor/display/vsync_mode = 1')
    expect(out).toContain('[gd_resource type="EditorSettings" format=3]')
  })

  test('已是 false → 幂等（内容不变）', () => {
    const src = REAL_LIKE.replace(`${KEY} = true`, `${KEY} = false`)
    expect(patchUnfocusedImport(src)).toBe(src)
  })

  test('键缺失 → 插入 [resource] 段首', () => {
    const src = '[gd_resource type="EditorSettings" format=3]\n\n[resource]\ninterface/editor/display/vsync_mode = 1\n'
    const out = patchUnfocusedImport(src)
    const lines = out.split('\n')
    expect(lines.indexOf('[resource]') + 1).toBe(lines.findIndex((l) => l.startsWith(KEY)))
    expect(out).toContain(`${KEY} = false`)
  })

  test('CRLF 文件：true → false 且不破坏行结构', () => {
    const src = REAL_LIKE.split('\n').join('\r\n')
    const out = patchUnfocusedImport(src)
    expect(out).toContain(`${KEY} = false`)
    expect(out).not.toContain(`${KEY} = true`)
    expect(out.split('\r\n').length).toBe(REAL_LIKE.split('\n').length)
  })

  test('容忍键值周围的空白差异', () => {
    const src = `[resource]\n  ${KEY}   =  true\n`
    expect(patchUnfocusedImport(src)).toContain(`${KEY} = false`)
  })

  test('无 [resource] 段的怪文件 → 原样返回（不硬造引擎可能拒载的文件）', () => {
    const src = 'not a real editor settings file\nsome text\n'
    expect(patchUnfocusedImport(src)).toBe(src)
  })
})
