/**
 * 项目场景清单数据面：fs:tree IPC（本窗项目受控遍历，按 sender 窗口绑定解析，无需 projectId 入参）
 * → 过滤场景文件（扩展名白名单 SSOT = shared/ipc.ts SCENE_EXTENSIONS，与 main 侧 normalizeSceneArg 同源）。
 * 实时刷新 = fs:events 推送驱动（main 侧合并去抖；watch 失效时由调用方的手动刷新兜底）。
 */
import { callShell } from '@/lib/shell'
import { isScenePath, type FsNode } from '../../../shared/ipc'

export interface ProjectScene {
  /** 项目内相对路径（POSIX）——embed 场景参数直用 */
  path: string
  /** 文件名（展示用） */
  name: string
}

/** 深度优先遍历收集场景文件（fs:tree 目录优先 + 组内按名排序 → 输出按路径排序保证稳定）。 */
function collectScenes(nodes: FsNode[], out: ProjectScene[]): void {
  for (const node of nodes) {
    if (node.type === 'file') {
      if (isScenePath(node.path)) out.push({ path: node.path, name: node.name })
    } else {
      collectScenes(node.children ?? [], out)
    }
  }
}

/** 装载本窗项目的场景清单（失败抛 ShellError 结构化错误）。 */
export async function loadProjectScenes(): Promise<ProjectScene[]> {
  const tree = await callShell(window.shell.fsTree())
  const out: ProjectScene[] = []
  collectScenes(tree, out)
  out.sort((a, b) => a.path.localeCompare(b.path))
  return out
}
