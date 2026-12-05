/**
 * sand3d 真环境 E2E（门控独立层，对标「重依赖链路显式触发、永不进默认测试集」）：
 * 仅 ANFOGAME_SAND3D_E2E=1 时运行；前置 = pnpm sand3d:setup 已完成（uv + Python 3.13 +
 * sand3d/bpy wheel）。覆盖 sand3d_run 全链路（程序落盘 → runner 子进程 → GLB + Cycles 预览）
 * 与 sand3d_docs 真实 vendored 文档读取。
 */

import { describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db/client'
import type { GatewayConfig } from '../src/config'
import { ToolRegistry, type ToolContext } from '../src/tools/registry'
import { registerSand3dTools } from '../src/tools/sand3d'

const gated = process.env.ANFOGAME_SAND3D_E2E === '1'
const d = gated ? describe : describe.skip

const repoSand3dDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'sand3d')

const PROGRAM = `import sand3d as s3d


def bracket(w=80, d=40, t=6, hole_d=6.6, pitch=50):
    plate = s3d.extrude("plate", s3d.rect(w, d, r=4), t)
    s3d.hole(plate, hole_d, on=s3d.grid(2, 1, pitch, 0))
    s3d.fillet(plate, 1, edges="top")
    return plate


def build():
    return bracket()
`

d('sand3d 真环境 E2E', () => {
  it('sand3d_run 全链路：bracket → GLB + Cycles 预览 PNG 落项目', async () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'anfogame-sand3d-e2e-'))
    try {
      const db = openDb(path.join(proj, '.anfogame-e2e.db'))
      const cfg = { sand3dEnvDir: repoSand3dDir, sand3dTimeoutMs: 300_000 } as GatewayConfig
      const ctx: ToolContext = { cfg, db, sessionId: null, source: 'http', unauthenticated: false, activeProject: { id: 'p1', path: proj } }
      const reg = new ToolRegistry()
      registerSand3dTools(reg)

      const rec = await reg.execute(ctx, 'sand3d_run', { name: 'bracket', program: PROGRAM })
      expect(rec.ok).toBe(true)
      const data = rec.data as {
        programPath: string
        exports: { format: string; path: string; bytes: number }[]
        preview: { path: string; renderer: string } | null
      }
      expect(data.programPath).toBe('assets/3d/bracket.py')
      expect(existsSync(path.join(proj, 'assets', '3d', 'bracket.py'))).toBe(true)
      const glb = data.exports.find((e) => e.format === 'glb')
      expect(glb).toBeDefined()
      expect(glb?.bytes).toBeGreaterThan(0)
      expect(existsSync(path.join(proj, 'assets', '3d', 'bracket.glb'))).toBe(true)
      expect(data.preview).not.toBeNull()
      expect(data.preview?.renderer).toBe('cycles')
      const png = path.join(proj, '.anfogame', 'sand3d', 'bracket.png')
      expect(existsSync(png)).toBe(true)
      expect(statSync(png).size).toBeGreaterThan(0)
      db.close()
    } finally {
      try {
        rmSync(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch (e) {
        console.warn(`[sand3d.e2e] 临时项目清理失败（OS 临时目录兜底）: ${proj}`, e)
      }
    }
  }, 300_000)

  it('sand3d_docs 读取真实 vendored 文档（api / guides 单篇）', async () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'anfogame-sand3d-e2e-docs-'))
    try {
      const db = openDb(path.join(proj, 'e2e-docs.db'))
      const cfg = { sand3dEnvDir: repoSand3dDir, sand3dTimeoutMs: 1000 } as GatewayConfig
      const ctx: ToolContext = { cfg, db, sessionId: null, source: 'http', unauthenticated: false, activeProject: { id: 'p1', path: proj } }
      const reg = new ToolRegistry()
      registerSand3dTools(reg)

      const api = await reg.execute(ctx, 'sand3d_docs', { topic: 'api' })
      expect(api.ok).toBe(true)
      expect((api.data as { truncated: boolean }).truncated).toBe(false)

      const water = await reg.execute(ctx, 'sand3d_docs', { topic: 'guides', guide: 'water' })
      expect(water.ok).toBe(true)
      expect((water.data as { content: string }).content.length).toBeGreaterThan(0)
      db.close()
    } finally {
      try {
        rmSync(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        // 纯文档读取无落盘，清理失败可忽略（OS 临时目录兜底）
      }
    }
  })
})
