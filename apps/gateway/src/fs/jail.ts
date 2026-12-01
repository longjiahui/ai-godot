/**
 * 路径监禁（R7）：一切文件操作限制在明确许可的根内。
 * 全部走 resolve + realpath 规范化后的前缀校验：防 ../、符号链接/junction、
 * Win32 大小写别名与尾随点号；realpath 需要目标存在，新建目录对最深存在祖先取 realpath。
 */

import path from 'node:path'
import { realpathSync } from 'node:fs'
import { ErrorCode, GatewayError } from '../errors'

/**
 * resolve 后 realpath 规范化。目标不存在时：对最深存在祖先 realpath、其余缺失段原样拼接
 * （缺失段已经过 resolve 归一，不再含 `..`；调用方约定新建目标的父级链路中仅尾部缺失，
 * 如 project_create / test_run 的脚本文件——更深的中间段缺失同样被逐级上溯正确处理）。
 */
function canonicalize(p: string): string {
  const resolved = path.resolve(p)
  try {
    return realpathSync(resolved)
  } catch {
    const missing: string[] = [path.basename(resolved)]
    let candidate = path.dirname(resolved)
    for (;;) {
      try {
        return path.join(realpathSync(candidate), ...missing)
      } catch {
        const parent = path.dirname(candidate)
        if (parent === candidate) return resolved // 已到根仍失败：退回 resolve 结果
        missing.unshift(path.basename(candidate))
        candidate = parent
      }
    }
  }
}

/** resolved 是否位于 root 内（含根本身）。path.win32.relative 大小写不敏感；`..foo` 是合法子项不算越界。 */
function isInsideRoot(root: string, resolved: string): boolean {
  const rel = path.relative(root, resolved)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** 断言 target 落在 allowedRoot 内（含根本身）并返回规范化后的绝对路径，否则 E_PATH_ESCAPED。 */
export function assertInside(allowedRoot: string, target: string): string {
  const root = canonicalize(allowedRoot)
  const resolved = canonicalize(target)
  if (!isInsideRoot(root, resolved)) {
    throw new GatewayError(
      ErrorCode.PathEscaped,
      `路径越狱：${resolved} 不在许可根 ${root} 内（R7）`
    )
  }
  return resolved
}

/** 断言 target 与每个 forbiddenRoot 无包含关系（防把仓库自身/工具区当项目目录）。 */
export function assertNotInsideAny(target: string, forbiddenRoots: readonly string[]): void {
  const resolved = canonicalize(target)
  for (const f of forbiddenRoots) {
    const root = canonicalize(f)
    if (resolved === root) {
      throw new GatewayError(ErrorCode.PathEscaped, `路径越狱：${resolved} 是受保护区本身`)
    }
    if (isInsideRoot(root, resolved)) {
      throw new GatewayError(ErrorCode.PathEscaped, `路径越狱：${resolved} 落在受保护区 ${root} 内`)
    }
  }
}
