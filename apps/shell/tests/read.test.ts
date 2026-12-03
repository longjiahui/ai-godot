/**
 * fs:read 受控读取单测（临时目录夹具，跑完必清理）：
 * 路径监禁（绝对/反斜杠/.. 段/越根）、扩展白名单（文本/图片/未知）、二进制嗅探拒读、
 * 大小上限（图片 stat 钳制）、文本超限截断（只读前缀 + truncated 标记）。
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readProjectFile, FS_READ_IMAGE_MAX_BYTES, FS_READ_TEXT_MAX_BYTES } from '../src/main/fs/read'
import { ServiceError } from '../src/main/errors'
import { ErrorCode } from '../src/shared/ipc'

const root = mkdtempSync(path.join(tmpdir(), 'anfogame-read-test-'))
afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Windows 句柄延迟：OS 临时目录兜底
  }
})

/** 在项目根内写夹具文件（rel 为相对 root 的 POSIX 路径；data 可传 Buffer）。 */
function write(rel: string, data: string | Buffer): void {
  const abs = path.resolve(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, data)
}

/** 断言 fn 抛出指定 code 的 ServiceError。 */
function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
    expect.unreachable(`应抛出 ${code}`)
  } catch (e) {
    expect(e).toBeInstanceOf(ServiceError)
    expect((e as ServiceError).code).toBe(code)
  }
}

/* ----------------------------- 路径监禁 ----------------------------- */

describe('readProjectFile · 路径监禁', () => {
  it('拒绝绝对路径 / 反斜杠 / 空串', () => {
    expectCode(() => readProjectFile(root, ''), ErrorCode.FsBadPath)
    expectCode(() => readProjectFile(root, path.resolve(root, 'a.gd')), ErrorCode.FsBadPath)
    expectCode(() => readProjectFile(root, 'scripts\\main.gd'), ErrorCode.FsBadPath)
    expectCode(() => readProjectFile(root, '/etc/passwd'), ErrorCode.FsBadPath)
  })

  it('拒绝 .. 段与空段', () => {
    expectCode(() => readProjectFile(root, '../outside.txt'), ErrorCode.FsBadPath)
    expectCode(() => readProjectFile(root, 'a/../../outside.txt'), ErrorCode.FsBadPath)
    expectCode(() => readProjectFile(root, 'a//b.gd'), ErrorCode.FsBadPath)
  })

  it('拒绝越出项目根（.. 之外的形式也被段校验前置拦截）', () => {
    write('in.gd', 'extends Node')
    expectCode(() => readProjectFile(root, '....//outside.txt'), ErrorCode.FsBadPath)
  })

  it('拒绝符号链接指向根外的目标', () => {
    const outside = path.join(path.dirname(root), `${path.basename(root)}-outside.txt`)
    writeFileSync(outside, 'secret')
    try {
      symlinkSync(outside, path.join(root, 'link.txt'))
    } catch {
      // Windows 非特权符号链接可能不可用：跳过该断言（监禁逻辑另有多层防护）
      return
    }
    expectCode(() => readProjectFile(root, 'link.txt'), ErrorCode.FsBadPath)
  })

  it('不存在的文件 → E_FS_NOT_FOUND', () => {
    expectCode(() => readProjectFile(root, 'no-such.gd'), ErrorCode.FsNotFound)
  })

  it('目录 → E_FS_NOT_FOUND（不是常规文件）', () => {
    write('sub/a.gd', 'extends Node')
    expectCode(() => readProjectFile(root, 'sub'), ErrorCode.FsNotFound)
  })
})

/* ----------------------------- 类型白名单 ----------------------------- */

describe('readProjectFile · 类型白名单', () => {
  it('文本扩展名返回 UTF-8 内容 + 完整大小', () => {
    write('scripts/main.gd', 'extends Node\n')
    const res = readProjectFile(root, 'scripts/main.gd')
    expect(res).toEqual({ kind: 'text', content: 'extends Node\n', truncated: false, size: 13 })
  })

  it('未知扩展名 → E_FS_UNSUPPORTED', () => {
    write('asset.model', 'bin')
    expectCode(() => readProjectFile(root, 'asset.model'), ErrorCode.FsUnsupported)
  })

  it('无扩展名 → E_FS_UNSUPPORTED', () => {
    write('LICENSE', 'MIT')
    expectCode(() => readProjectFile(root, 'LICENSE'), ErrorCode.FsUnsupported)
  })

  it('文本白名单但内容含 NUL（二进制伪装）→ E_FS_UNSUPPORTED', () => {
    write('fake.gd', Buffer.from([0x67, 0x00, 0x64]))
    expectCode(() => readProjectFile(root, 'fake.gd'), ErrorCode.FsUnsupported)
  })

  it('场景文件（.tscn）走文本臂：kind=text', () => {
    write('scenes/main.tscn', '[gd_scene format=3]\n')
    const res = readProjectFile(root, 'scenes/main.tscn')
    expect(res.kind).toBe('text')
  })

  it('图片返回 dataUrl（扩展名对应 MIME）', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    write('icon.png', png)
    const res = readProjectFile(root, 'icon.png')
    expect(res).toEqual({ kind: 'image', dataUrl: `data:image/png;base64,${png.toString('base64')}`, size: png.length })
  })
})

/* ----------------------------- 大小上限与截断 ----------------------------- */

describe('readProjectFile · 大小上限与截断', () => {
  it('图片超上限 → E_FS_TOO_LARGE（stat 钳制，读取前生效）', () => {
    write('big.png', Buffer.alloc(FS_READ_IMAGE_MAX_BYTES + 1))
    expectCode(() => readProjectFile(root, 'big.png'), ErrorCode.FsTooLarge)
  })

  it('文本超 FS_READ_TEXT_MAX_BYTES → 只读前缀 + truncated=true', () => {
    const big = Buffer.alloc(FS_READ_TEXT_MAX_BYTES + 100, 0x61) // 'a' 填充，无 NUL
    write('big.gd', big)
    const res = readProjectFile(root, 'big.gd')
    expect(res.kind).toBe('text')
    if (res.kind !== 'text') return
    expect(res.truncated).toBe(true)
    expect(res.size).toBe(big.length)
    // 前缀内容 = 前 512KB 的 'a'（ASCII 无多字节边界问题）
    expect(Buffer.byteLength(res.content, 'utf-8')).toBe(FS_READ_TEXT_MAX_BYTES)
    expect(res.content).toMatch(/^a+$/)
  })

  it('文本恰在上限内 → truncated=false 不截断', () => {
    write('edge.gd', 'x'.repeat(FS_READ_TEXT_MAX_BYTES))
    const res = readProjectFile(root, 'edge.gd')
    expect(res.kind).toBe('text')
    if (res.kind !== 'text') return
    expect(res.truncated).toBe(false)
    expect(res.size).toBe(FS_READ_TEXT_MAX_BYTES)
  })
})
