/**
 * 项目文件树 watch（main 单点）：递归监听项目目录，变更合并去抖后回调。
 * - 递归 watch 是 Windows 原生能力（ReadDirectoryChangesW），零新依赖；
 * - 忽略规则与 fs:tree 跳过规则同源：点开头条目与 node_modules 不进树，也不触发刷新
 *   （Godot 编辑器空闲期对 .godot 的持续写入不得造成无效重载）；
 * - fs.watch 缓冲溢出时 filename 为 null/非串 —— 按「已变更」放行自愈；
 * - watcher error：关闭 + warn（树冻结，renderer 手动刷新兜底），不自动重试。
 */

import { watch, type FSWatcher } from 'node:fs'
import { logger } from '../logger'

/** trailing 防抖窗口：最后一次变更后静默满该时长才触发一次。 */
export const FS_COALESCE_MS = 500
/** maxWait：从首个未触发变更起的最长等待；防止 Godot 长导入等持续写入无限推迟刷新。 */
export const FS_MAX_WAIT_MS = 2000

/** 变更路径是否应忽略（relPath 为 watcher 给出的项目内相对路径；null = 溢出事件，放行）。 */
export function isIgnoredChange(relPath: string | null): boolean {
  if (relPath === null || relPath === '') return false
  const segments = relPath.replaceAll('\\', '/').split('/')
  return segments.some((s) => s.startsWith('.') || s === 'node_modules')
}

export interface CoalescerOptions {
  coalesceMs: number
  maxWaitMs: number
  /** 合并后的单次触发回调 */
  fire: () => void
  /** 计时器注入（测试 fake timers 用）；缺省 setTimeout/clearTimeout */
  setTimer?: (ms: number, cb: () => void) => unknown
  clearTimer?: (handle: unknown) => void
}

export interface FsChangeCoalescer {
  /** 上报一次变更（调用前已过 isIgnoredChange 过滤） */
  change(): void
  dispose(): void
}

/**
 * 变更合并器（纯逻辑，可单测）：trailing 防抖 + maxWait 兜底。
 * 风暴合并为一次触发；maxWait 从首个未触发变更起计时，保证持续写入期间不无限推迟。
 */
export function createFsChangeCoalescer(opts: CoalescerOptions): FsChangeCoalescer {
  const setTimer = opts.setTimer ?? ((ms: number, cb: () => void) => setTimeout(cb, ms))
  const clearTimer = opts.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let trailing: unknown = null
  let maxWait: unknown = null
  let disposed = false

  const clearAll = (): void => {
    if (trailing !== null) {
      clearTimer(trailing)
      trailing = null
    }
    if (maxWait !== null) {
      clearTimer(maxWait)
      maxWait = null
    }
  }
  const fire = (): void => {
    clearAll()
    if (!disposed) opts.fire()
  }

  return {
    change(): void {
      if (disposed) return
      if (maxWait === null) maxWait = setTimer(opts.maxWaitMs, fire)
      if (trailing !== null) clearTimer(trailing)
      trailing = setTimer(opts.coalesceMs, fire)
    },
    dispose(): void {
      disposed = true
      clearAll()
    }
  }
}

export interface ProjectFsWatch {
  close(): void
}

/** 懒建 per-session watcher：变更（过滤 + 合并去抖后）触发 onChanged。创建失败直接抛（调用方决定降级语义）。 */
export function startProjectFsWatch(root: string, onChanged: () => void): ProjectFsWatch {
  const coalescer = createFsChangeCoalescer({
    coalesceMs: FS_COALESCE_MS,
    maxWaitMs: FS_MAX_WAIT_MS,
    fire: onChanged
  })

  const watcher: FSWatcher = watch(root, { recursive: true }, (_event, filename) => {
    const rel = typeof filename === 'string' ? filename : null
    if (!isIgnoredChange(rel)) coalescer.change()
  })
  watcher.on('error', (e) => {
    logger.warn('fs watch error, watch closed（树冻结，手动刷新兜底）', { root, error: String(e) })
    close()
  })
  const close = (): void => {
    coalescer.dispose()
    watcher.close()
  }
  return { close }
}
