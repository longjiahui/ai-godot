/**
 * 项目 gateway 元数据区（.anfogame/<sub>）单点：目录确保 + .gdignore 幂等兜底（挡 Godot 导入）。
 * `.anfogame` 为保留目录（agent 参数禁入，jail assertNotInsideAny）；sand3d 预览 / 快照 PNG /
 * gateway.db 等配套产物归此。sand3d.ts / snapshot.ts / gameframe.ts 共用本单点。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function ensureMetaArea(projectRoot: string, sub: string): string {
  const metaDir = path.join(projectRoot, '.anfogame')
  const gdignore = path.join(metaDir, '.gdignore')
  if (!existsSync(gdignore)) {
    mkdirSync(metaDir, { recursive: true })
    writeFileSync(gdignore, '', 'utf-8')
  }
  const dir = path.join(metaDir, sub)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}
