import { app } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * 包资源绝对路径（SSOT：`apps/shell/resources/` 下的静态素材）。
 * 开发态 = app.getAppPath()/resources；打包态 = process.resourcesPath/resources（按需 extraResources 落位）。
 * 命中优先返回存在的候选，全缺时回退第一个（调用方据 isEmpty 等做 fail-fast）。
 */
export function resourceFile(name: string): string {
  const candidates = [
    path.join(app.getAppPath(), 'resources', name),
    path.join(process.resourcesPath, 'resources', name)
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0] as string
}
