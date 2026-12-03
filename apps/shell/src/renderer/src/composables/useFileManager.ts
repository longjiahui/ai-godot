/**
 * 文件树数据面：FileNode = shared FsNode 契约别名（SSOT，禁手写同构模型）。
 * 装载 = fs:tree IPC（本窗项目受控遍历，按 sender 窗口绑定解析，无需 projectId 入参）；
 * 实时刷新 = fs:events 推送驱动（FileManager 订阅，main 侧合并去抖）。
 * 预览读取 = fs:read IPC（受控读取：路径监禁 + 扩展白名单 + 大小上限，main 侧单点）。
 */
import { callShell } from '@/lib/shell'
import type { FsNode, FsReadResult } from '../../../shared/ipc'

export type FileNode = FsNode

/** 装载本窗项目文件树。 */
export async function loadProjectTree(): Promise<FileNode[]> {
  return callShell(window.shell.fsTree())
}

/** 读取项目内单文件预览内容（path = fs:tree 给出的相对路径；失败抛 ShellError 结构化错误）。 */
export async function readProjectFile(path: string): Promise<FsReadResult> {
  return callShell(window.shell.fsRead(path))
}

/** 统计文件数（不含目录）。 */
export function countFiles(nodes: FileNode[]): number {
  return nodes.reduce(
    (acc, node) => acc + (node.type === 'file' ? 1 : countFiles(node.children ?? [])),
    0
  )
}
