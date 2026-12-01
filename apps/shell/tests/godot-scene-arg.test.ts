/**
 * normalizeSceneArg 纯函数单测（场景预览安全边界）：
 * 合法相对路径（含 res:// 前缀、反斜杠、.scn、大小写扩展名）与全部拒绝路径
 * （绝对路径 / 盘符 / .. 越界 / 空段 / 空串 / 非场景扩展名）。
 * 断言口径：ServiceError.code（结构化分流语义，message 仅展示）。
 */
import { describe, expect, it } from 'vitest'
import { ServiceError } from '../src/main/errors'
import { normalizeSceneArg } from '../src/main/godot/launcher'

/** 断言抛 E_GODOT_BAD_SCENE（场景启动参数非法唯一错误码）。 */
function expectBadScene(fn: () => unknown): void {
  try {
    fn()
    expect.unreachable('should throw ServiceError(E_GODOT_BAD_SCENE)')
  } catch (e) {
    expect(e).toBeInstanceOf(ServiceError)
    expect((e as ServiceError).code).toBe('E_GODOT_BAD_SCENE')
  }
}

describe('normalizeSceneArg · 合法路径', () => {
  it('普通相对路径原样通过', () => {
    expect(normalizeSceneArg('scenes/main.tscn')).toBe('scenes/main.tscn')
  })

  it('剥 res:// 前缀', () => {
    expect(normalizeSceneArg('res://level/level.tscn')).toBe('level/level.tscn')
  })

  it('反斜杠归一为 POSIX 分隔符', () => {
    expect(normalizeSceneArg('scenes\\main.tscn')).toBe('scenes/main.tscn')
  })

  it('.scn 扩展名在白名单内', () => {
    expect(normalizeSceneArg('res://scenes/foo.scn')).toBe('scenes/foo.scn')
  })

  it('扩展名大小写不敏感（原样保留大小写）', () => {
    expect(normalizeSceneArg('Main.TSCN')).toBe('Main.TSCN')
  })
})

describe('normalizeSceneArg · 拒绝路径', () => {
  it('绝对路径（/ 开头）拒绝', () => {
    expectBadScene(() => normalizeSceneArg('/etc/passwd.tscn'))
  })

  it('盘符路径拒绝', () => {
    expectBadScene(() => normalizeSceneArg('C:\\proj\\x.tscn'))
  })

  it('.. 越界拒绝（开头与中间）', () => {
    expectBadScene(() => normalizeSceneArg('../x.tscn'))
    expectBadScene(() => normalizeSceneArg('scenes/../x.tscn'))
  })

  it('. 当前段拒绝', () => {
    expectBadScene(() => normalizeSceneArg('./x.tscn'))
  })

  it('空段拒绝（连续分隔符）', () => {
    expectBadScene(() => normalizeSceneArg('scenes//x.tscn'))
  })

  it('空串拒绝', () => {
    expectBadScene(() => normalizeSceneArg(''))
  })

  it('res:// 空路径拒绝', () => {
    expectBadScene(() => normalizeSceneArg('res://'))
  })

  it('非场景扩展名拒绝', () => {
    expectBadScene(() => normalizeSceneArg('scripts/main.gd'))
  })
})
