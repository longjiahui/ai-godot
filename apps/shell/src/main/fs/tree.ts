/**
 * fs:tree 服务：项目内受控遍历（只读、路径监禁、资源上限在遍历过程中生效）。
 * - 全局条目预算跨整棵树递减，耗尽即停 + warn（不做先全量后检查）；
 * - 跳过点开头条目与 node_modules（.godot / .git 属点开头一并跳过）；
 * - 目录优先、组内按名称排序；文件入 children（树供场景预览选择，文件必须可选）；
 * - 单目录读取失败仅 warn 跳过该目录（并发改动/权限容错），不中断整棵树；
 * - path 一律 POSIX 分隔符（手动 `/` 拼接，不用 path.join 结果直出）。
 */

import { readdirSync, type Dirent } from 'node:fs'
import path from 'node:path'
import type { FsNode } from '../../shared/ipc'
import { logger } from '../logger'

export const TREE_MAX_ENTRIES = 2000
export const TREE_MAX_DEPTH = 8

function isSkipped(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules'
}

function byName(a: Dirent, b: Dirent): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export function readProjectTree(root: string): FsNode[] {
  let budget = TREE_MAX_ENTRIES
  let budgetExhausted = false
  let depthPruned = false

  const readDir = (absDir: string, relDir: string, depth: number): FsNode[] => {
    if (depth > TREE_MAX_DEPTH) {
      depthPruned = true
      return []
    }
    if (budget <= 0) return []
    let dirents: Dirent[]
    try {
      dirents = readdirSync(absDir, { withFileTypes: true })
    } catch (e) {
      logger.warn('fs:tree readdir failed, dir skipped', { dir: absDir, error: String(e) })
      return []
    }
    const dirs: Dirent[] = []
    const files: Dirent[] = []
    for (const d of dirents) {
      if (isSkipped(d.name)) continue
      ;(d.isDirectory() ? dirs : files).push(d)
    }
    dirs.sort(byName)
    files.sort(byName)

    const nodes: FsNode[] = []
    const childRel = (name: string): string => (relDir === '' ? name : `${relDir}/${name}`)
    for (const d of dirs) {
      if (budget <= 0) {
        budgetExhausted = true
        break
      }
      budget -= 1
      nodes.push({ name: d.name, path: childRel(d.name), type: 'dir', children: readDir(path.join(absDir, d.name), childRel(d.name), depth + 1) })
    }
    for (const d of files) {
      if (budget <= 0) {
        budgetExhausted = true
        break
      }
      budget -= 1
      nodes.push({ name: d.name, path: childRel(d.name), type: 'file' })
    }
    return nodes
  }

  const tree = readDir(root, '', 1)
  if (budgetExhausted) logger.warn('fs:tree entry budget exhausted, tree truncated', { root, budget: TREE_MAX_ENTRIES })
  if (depthPruned) logger.warn('fs:tree depth limit pruned branches', { root, depth: TREE_MAX_DEPTH })
  return tree
}
