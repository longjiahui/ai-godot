/**
 * chat agent 的 skills 控制器：三根目录发现 + 每轮索引注入 + load_skill 工具。
 * run 生命周期级：beforeRun 每轮重扫磁盘（技能改动下一轮 run 即生效，无需重建 agent），
 * load_skill 调用时新鲜读盘。解析 SSOT = SDK `parseAgentSkillMarkdown`（Agent Skills 规范严格解析）。
 * 目录优先级：项目 `.anfogame/skills` > `~/.anfogame/skills` > `~/.agents/skills`（同名先到先得）；
 * 坏 skill 隔离跳过并记入 skipped（调用方 warn 留痕），不拖垮其余技能。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createTool, parseAgentSkillMarkdown, type AgentTool, type ParsedAgentSkill } from '@cline/sdk'
import { z } from 'zod'
import type { SkillView } from '../../shared/ipc'

export const LOAD_SKILL_TOOL_NAME = 'load_skill'

export type SkillSource = 'project' | 'anfogame' | 'agents'

export interface SkillRoot {
  source: SkillSource
  dir: string
}

export interface SkillEntry {
  source: SkillSource
  /** SKILL.md 所在目录（绝对路径；load_skill 读取锚点） */
  dir: string
  parsed: ParsedAgentSkill
}

export interface SkillScanResult {
  entries: SkillEntry[]
  /** 被隔离的坏技能（目录 → 错误消息） */
  skipped: Array<{ dir: string; error: string }>
}

/** load_skill 入参监禁：首字符字母/数字（拒绝 `.`/`..`/绝对路径/盘符），其余限 slug 字符集，
 * 且禁止路径分隔符——名字恒为单段目录名，不存在跨段穿越面（R7 同精神）。 */
const SKILL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** 三根目录单点（优先级即数组顺序）。 */
export function skillsRoots(projectPath: string, homeDir: string): SkillRoot[] {
  return [
    { source: 'project', dir: path.join(projectPath, '.anfogame', 'skills') },
    { source: 'anfogame', dir: path.join(homeDir, '.anfogame', 'skills') },
    { source: 'agents', dir: path.join(homeDir, '.agents', 'skills') }
  ]
}

/** 扫描全部根目录（每根一次 readdir；坏根/坏目录/坏 skill 逐条隔离）。 */
export function scanSkills(roots: SkillRoot[]): SkillScanResult {
  const byName = new Map<string, SkillEntry>()
  const skipped: SkillScanResult['skipped'] = []
  for (const root of roots) {
    if (!existsSync(root.dir)) continue
    let dirNames: string[]
    try {
      dirNames = readdirSync(root.dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    } catch (e) {
      skipped.push({ dir: root.dir, error: e instanceof Error ? e.message : String(e) })
      continue
    }
    for (const dirName of dirNames) {
      const skillDir = path.join(root.dir, dirName)
      const skillFile = path.join(skillDir, 'SKILL.md')
      if (!existsSync(skillFile)) continue
      try {
        const parsed = parseAgentSkillMarkdown(readFileSync(skillFile, 'utf8'), dirName)
        // 键 = 解析后的技能名（规范要求与目录名一致；重名跨根按优先级先到先得）
        if (!byName.has(parsed.metadata.name)) {
          byName.set(parsed.metadata.name, { source: root.source, dir: skillDir, parsed })
        }
      } catch (e) {
        skipped.push({ dir: skillDir, error: e instanceof Error ? e.message : String(e) })
      }
    }
  }
  return { entries: [...byName.values()], skipped }
}

export class SkillsController {
  constructor(private readonly roots: SkillRoot[]) {}

  /** 有效合并列表（每调用重扫，幂等纯读）。 */
  list(): SkillScanResult {
    return scanSkills(this.roots)
  }

  /** IPC 视图面（chat:skills 返回面）。 */
  views(): SkillView[] {
    return this.list().entries.map((e) => ({
      name: e.parsed.metadata.name,
      description: e.parsed.metadata.description,
      source: e.source
    }))
  }

  /** 索引段（beforeRun.appendContext 注入面）；无技能返回 null（不注入）。 */
  buildIndexSection(): string | null {
    const { entries } = this.list()
    if (entries.length === 0) return null
    const lines = entries.map((e) => `- ${e.parsed.metadata.name}: ${e.parsed.metadata.description}`)
    return `<available_skills>\n${lines.join('\n')}\n</available_skills>`
  }

  /** beforeRun hook 适配：无技能返回 undefined（SDK 不注入 hook context 消息）。 */
  beforeRunHook(): { appendContext?: string } | undefined {
    const section = this.buildIndexSection()
    return section === null ? undefined : { appendContext: section }
  }

  /** load_skill 工具：调用时读盘解析（新鲜读，技能编辑即时可见）。 */
  buildLoadSkillTool(): AgentTool {
    return createTool({
      name: LOAD_SKILL_TOOL_NAME,
      description:
        '加载一个技能的完整说明。会话开头的 <available_skills> 索引列出可用技能；需要遵循某技能的完整规范时先调用本工具。',
      inputSchema: z.toJSONSchema(z.object({ name: z.string().describe('技能名（见 available_skills 索引）') })),
      execute: async (input: unknown) => this.loadSkill(input)
    })
  }

  private loadSkill(input: unknown): { output: unknown; isError?: boolean } {
    const raw = (input as { name?: unknown } | null | undefined)?.name
    const name = typeof raw === 'string' ? raw : ''
    if (!SKILL_NAME_PATTERN.test(name)) {
      return { output: { error: `技能名非法: "${name}"（仅限字母/数字/._-，且不以 . 开头）` }, isError: true }
    }
    // list() 即刻重扫 = 新鲜读盘（技能编辑即时可见）；entry.parsed 即为最新解析结果
    const { entries } = this.list()
    const entry = entries.find((e) => e.parsed.metadata.name === name)
    if (entry === undefined) {
      return { output: { error: `未知技能: "${name}"（见会话开头的 available_skills 索引）` }, isError: true }
    }
    return {
      output: {
        name: entry.parsed.metadata.name,
        description: entry.parsed.metadata.description,
        instructions: entry.parsed.instructions
      }
    }
  }
}
