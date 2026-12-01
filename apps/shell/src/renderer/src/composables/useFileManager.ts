/**
 * 文件树数据面：FileNode = shared FsNode 契约别名（SSOT，禁手写同构模型）。
 * 装载 = fs:tree IPC（本窗项目受控遍历，按 sender 窗口绑定解析，无需 projectId 入参）；
 * 实时刷新 = fs:events 推送驱动（FileManager 订阅，main 侧合并去抖）。
 */
import { callShell } from '@/lib/shell'
import type { FsNode } from '../../../shared/ipc'

export type FileNode = FsNode

/** 装载本窗项目文件树。 */
export async function loadProjectTree(): Promise<FileNode[]> {
  return callShell(window.shell.fsTree())
}

/** 统计文件数（不含目录）。 */
export function countFiles(nodes: FileNode[]): number {
  return nodes.reduce(
    (acc, node) => acc + (node.type === 'file' ? 1 : countFiles(node.children ?? [])),
    0
  )
}
