/**
 * fs:tree 受控遍历单测（临时目录夹具，跑完必清理）：
 * 点开头/node_modules 过滤、目录优先 + 名称排序、POSIX 路径、深度上限剪枝、条目预算截断。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readProjectTree, TREE_MAX_DEPTH, TREE_MAX_ENTRIES } from '../src/main/fs/tree'
import type { FsNode } from '../src/shared/ipc'

const root = mkdtempSync(path.join(tmpdir(), 'anfogame-tree-test-'))
afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Windows 句柄延迟：OS 临时目录兜底
  }
})

/** 写夹具文件（rel 可为相对 root 的路径或绝对路径；resolve 对绝对路径原样返回）。 */
function write(rel: string, content = ''): void {
  const abs = path.resolve(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf-8')
}

/** 按路径在树中查找节点（POSIX 相对路径）。 */
function find(nodes: FsNode[], rel: string): FsNode | undefined {
  const [head, ...rest] = rel.split('/')
  for (const n of nodes) {
    if (n.name !== head) continue
    if (rest.length === 0) return n
    return find(n.children ?? [], rest.join('/'))
  }
  return undefined
}

/* ----------------------------- 夹具 ----------------------------- */

// 顺序故意乱：断言「目录优先 + 组内名称排序」
const projDir = path.join(root, 'proj')
write(path.join(projDir, 'zeta.txt'))
write(path.join(projDir, 'scenes/level.tscn'))
write(path.join(projDir, 'scenes/main.tscn'))
write(path.join(projDir, 'alpha/inner.gd'))
write(path.join(projDir, 'scripts/main.gd'))
// 应跳过：点开头（含 .godot/.git）与 node_modules
write(path.join(projDir, '.godot/editor/cache.cfg'))
write(path.join(projDir, '.git/HEAD'))
write(path.join(projDir, '.hidden.txt'))
write(path.join(projDir, 'node_modules/pkg/index.js'))

const deepDir = path.join(root, 'deep')
let deepRel = ''
for (let i = 1; i <= TREE_MAX_DEPTH + 3; i++) deepRel += `d${i}/`
write(path.join(deepDir, deepRel, 'leaf.txt'))

const fatDir = path.join(root, 'fat')
for (let i = 0; i < TREE_MAX_ENTRIES + 50; i++) write(path.join(fatDir, `f${String(i).padStart(4, '0')}.txt`))

describe('readProjectTree · 过滤与排序', () => {
  it('跳过点开头条目与 node_modules', () => {
    const tree = readProjectTree(projDir)
    const names = tree.map((n) => n.name)
    expect(names).not.toContain('.godot')
    expect(names).not.toContain('.git')
    expect(names).not.toContain('.hidden.txt')
    expect(names).not.toContain('node_modules')
    expect(find(tree, '.godot/editor/cache.cfg')).toBeUndefined()
  })

  it('目录优先、组内按名称排序', () => {
    const tree = readProjectTree(projDir)
    const firstDirIdx = tree.findIndex((n) => n.type === 'dir')
    const firstFileIdx = tree.findIndex((n) => n.type === 'file')
    expect(firstDirIdx).toBeLessThan(firstFileIdx)
    const dirs = tree.filter((n) => n.type === 'dir').map((n) => n.name)
    const files = tree.filter((n) => n.type === 'file').map((n) => n.name)
    expect(dirs).toEqual(['alpha', 'scenes', 'scripts'])
    expect(files).toEqual(['zeta.txt'])
  })

  it('路径恒为 POSIX 分隔符', () => {
    const tree = readProjectTree(projDir)
    const walk = (nodes: FsNode[]): void => {
      for (const n of nodes) {
        expect(n.path).not.toContain('\\')
        if (n.children !== undefined) walk(n.children)
      }
    }
    walk(tree)
    expect(find(tree, 'scenes/main.tscn')?.path).toBe('scenes/main.tscn')
  })
})

describe('readProjectTree · 上限', () => {
  it('深度超限剪枝（叶子不出现）', () => {
    const tree = readProjectTree(deepDir)
    // d1..dTREE_MAX_DEPTH 都在（每层一个目录），再深层被剪 → leaf 不可见
    let node: FsNode | undefined = tree[0]
    const levels: string[] = []
    while (node !== undefined && node.type === 'dir') {
      levels.push(node.name)
      node = node.children?.[0]
    }
    expect(levels).toEqual(Array.from({ length: TREE_MAX_DEPTH }, (_, i) => `d${i + 1}`))
    expect(find(tree, `${deepRel}leaf.txt`)).toBeUndefined()
  })

  it('条目预算耗尽截断（耗尽即停，不超预算）', () => {
    const tree = readProjectTree(fatDir)
    expect(tree.length).toBe(TREE_MAX_ENTRIES)
  })
})
