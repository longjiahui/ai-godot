import type { Project } from '@/composables/useProjects'

/** 文件树节点（原型 mock；真实实现 = gateway fs 面在路径监禁内读取）。 */
export interface FileNode {
  name: string
  /** 项目内相对路径 */
  path: string
  type: 'file' | 'dir'
  children?: FileNode[]
}

function n(name: string, path: string, children?: FileNode[]): FileNode {
  return children === undefined ? { name, path, type: 'file' } : { name, path, type: 'dir', children }
}

/** 原型 mock：Godot 项目典型结构；随项目名生成，真实实现时由 fs 面顶替。 */
export function buildMockTree(_project: Project): FileNode[] {
  return [
    n('project.godot', 'project.godot'),
    n('icon.svg', 'icon.svg'),
    n('scenes', 'scenes', [
      n('main.tscn', 'scenes/main.tscn'),
      n('asteroid.tscn', 'scenes/asteroid.tscn')
    ]),
    n('scripts', 'scripts', [
      n('main.gd', 'scripts/main.gd'),
      n('asteroid.gd', 'scripts/asteroid.gd'),
      n('hud.gd', 'scripts/hud.gd')
    ]),
    n('assets', 'assets', [
      n('sprites', 'assets/sprites', [
        n('player.png', 'assets/sprites/player.png'),
        n('asteroid.png', 'assets/sprites/asteroid.png')
      ]),
      n('audio', 'assets/audio', [n('laser.wav', 'assets/audio/laser.wav')])
    ]),
    n('tests', 'tests', [n('test_runner.gd', 'tests/test_runner.gd')])
  ]
}

/** 统计文件数（不含目录）。 */
export function countFiles(nodes: FileNode[]): number {
  return nodes.reduce(
    (acc, node) => acc + (node.type === 'file' ? 1 : countFiles(node.children ?? [])),
    0
  )
}
