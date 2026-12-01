/**
 * 路径监禁（R7）：一切文件操作限制在明确许可的根内。
 * 全部走 resolve 后的前缀校验（防 ../、符号链接外的常规逃逸）；纯函数可测。
 */

import path from 'node:path'
import { ErrorCode, GatewayError } from '../errors'

/** 断言 target 落在 allowedRoot 内（含根本身）并返回解析后的绝对路径，否则 E_PATH_ESCAPED。 */
export function assertInside(allowedRoot: string, target: string): string {
  const root = path.resolve(allowedRoot)
  const resolved = path.resolve(target)
  const rel = path.relative(root, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new GatewayError(
      ErrorCode.PathEscaped,
      `路径越狱：${resolved} 不在许可根 ${root} 内（R7）`
    )
  }
  return resolved
}

/** 断言 target 与每个 forbiddenRoot 无包含关系（防把仓库自身/工具区当项目目录）。 */
export function assertNotInsideAny(target: string, forbiddenRoots: readonly string[]): void {
  const resolved = path.resolve(target)
  for (const f of forbiddenRoots) {
    const root = path.resolve(f)
    if (resolved === root) {
      throw new GatewayError(ErrorCode.PathEscaped, `路径越狱：${resolved} 是受保护区本身`)
    }
    const rel = path.relative(root, resolved)
    if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      throw new GatewayError(ErrorCode.PathEscaped, `路径越狱：${resolved} 落在受保护区 ${root} 内`)
    }
  }
}
