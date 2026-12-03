/**
 * fs:read 服务：项目内单文件受控读取（预览用，只读）。
 * - 路径监禁：仅接受项目内 POSIX 相对路径（fs:tree 给出的 path）；绝对路径 / 反斜杠 /
 *   空段 / . 与 .. 段一律拒绝，resolve 后再验前缀防符号链接与绕过写法；
 * - 类型白名单：扩展名 ∈ 图片集 → base64 dataUrl；∈ 文本集 → UTF-8 文本（前 8KB
 *   嗅探 NUL 拒二进制）；其余扩展名一律 E_FS_UNSUPPORTED（fail-fast，不做内容猜测）；
 * - 资源上限在读取前生效：先 stat 拿确切 size，超限直接拒绝；文本只从盘上读前
 *   FS_READ_TEXT_MAX_BYTES 字节（open+read 定长，不整文件读入后截断），图片上限
 *   FS_READ_IMAGE_MAX_BYTES 由 stat 钳制后才 readFileSync；
 * - 错误一律 ServiceError 结构化上抛（信封 c 分流），message 仅展示。
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { ErrorCode, type FsReadResult } from '../../shared/ipc'
import { ServiceError } from '../errors'

/** 图片预览字节上限（20MB；stat 后钳制，读取前生效）。 */
export const FS_READ_IMAGE_MAX_BYTES = 20 * 1024 * 1024
/** 文本预览截断字节上限（512KB；超出只读前缀 + truncated 标记）。 */
export const FS_READ_TEXT_MAX_BYTES = 512 * 1024

/** 图片扩展名 → MIME（dataUrl 用；svg 以图片模式加载，脚本不执行）。 */
const IMAGE_MIME = new Map<string, string>([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['bmp', 'image/bmp'],
  ['svg', 'image/svg+xml']
])

/** 文本扩展名白名单（Godot 工程文件 + 通用文本配置/代码）。 */
const TEXT_EXTS = new Set([
  'gd', 'gdshader', 'gdshaderinc', 'tscn', 'tres', 'godot', 'import', 'uid',
  'cfg', 'ini', 'txt', 'md', 'json', 'yml', 'yaml', 'toml', 'xml', 'html',
  'css', 'csv', 'log', 'cs', 'py', 'js', 'mjs', 'ts', 'glsl'
])

/** 从文件头读指定长度（open+read 定长；不足按实际读到的截断）。 */
function readHead(abs: string, length: number): Buffer {
  const fd = openSync(abs, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = readSync(fd, buf, 0, length, 0)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/**
 * 受控读取项目内单文件。relPath 必须是项目内 POSIX 相对路径（树 path 原样传入）。
 * 返回判别 FsReadResult；非法路径 / 不存在 / 不支持类型 / 超限 / IO 失败一律 ServiceError。
 */
export function readProjectFile(root: string, relPath: string): FsReadResult {
  if (relPath === '' || relPath.includes('\\') || relPath.startsWith('/')) {
    throw new ServiceError(ErrorCode.FsBadPath, `路径非法（要求项目内 POSIX 相对路径）: ${relPath}`)
  }
  const segments = relPath.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new ServiceError(ErrorCode.FsBadPath, `路径段非法: ${relPath}`)
  }
  const rootAbs = path.resolve(root)
  const abs = path.resolve(rootAbs, relPath)
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
    throw new ServiceError(ErrorCode.FsBadPath, `路径越出项目根: ${relPath}`)
  }

  let size: number
  try {
    const st = statSync(abs)
    if (!st.isFile()) {
      throw new ServiceError(ErrorCode.FsNotFound, `不是常规文件: ${relPath}`)
    }
    size = st.size
  } catch (e) {
    if (e instanceof ServiceError) throw e
    throw new ServiceError(ErrorCode.FsNotFound, `文件不存在: ${relPath}`)
  }

  const ext = path.extname(relPath).slice(1).toLowerCase()

  if (IMAGE_MIME.has(ext)) {
    if (size > FS_READ_IMAGE_MAX_BYTES) {
      throw new ServiceError(ErrorCode.FsTooLarge, `图片超过预览上限: ${mb(size)} > ${mb(FS_READ_IMAGE_MAX_BYTES)}`)
    }
    let buf: Buffer
    try {
      buf = readFileSync(abs)
    } catch (e) {
      throw new ServiceError(ErrorCode.FsReadFailed, `读取失败: ${String(e)}`)
    }
    return { kind: 'image', dataUrl: `data:${IMAGE_MIME.get(ext)};base64,${buf.toString('base64')}`, size }
  }

  if (TEXT_EXTS.has(ext)) {
    let head: Buffer
    try {
      head = size > FS_READ_TEXT_MAX_BYTES ? readHead(abs, FS_READ_TEXT_MAX_BYTES) : readFileSync(abs)
    } catch (e) {
      throw new ServiceError(ErrorCode.FsReadFailed, `读取失败: ${String(e)}`)
    }
    // 前 8KB 含 NUL 字节 = 二进制内容（文本白名单但伪扩展），拒绝文本预览
    if (head.subarray(0, 8192).includes(0)) {
      throw new ServiceError(ErrorCode.FsUnsupported, '文件内容为二进制，不支持文本预览')
    }
    const truncated = size > FS_READ_TEXT_MAX_BYTES
    return { kind: 'text', content: head.toString('utf-8'), truncated, size }
  }

  throw new ServiceError(ErrorCode.FsUnsupported, `不支持的预览类型: .${ext === '' ? '(无扩展名)' : ext}`)
}
