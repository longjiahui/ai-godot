/**
 * skills 控制器单测（临时目录，跑完必清理）。
 * 锁定：三根目录优先级与同名先到先得、坏 skill 隔离跳过、索引文本形状、
 * beforeRun 注入面（无技能=undefined）、load_skill 工具（有效/未知/名字监禁/新鲜度）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOAD_SKILL_TOOL_NAME,
  SkillsController,
  skillsRoots,
  scanSkills,
  type SkillRoot
} from '../src/main/chat/skills-controller'

let dir: string
let projectPath: string
let homeDir: string
let controller: SkillsController

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'anfogame-skills-'))
  projectPath = path.join(dir, 'project')
  homeDir = path.join(dir, 'home')
  controller = new SkillsController(skillsRoots(projectPath, homeDir))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeSkill(dirPath: string, name: string, description: string, body = '指令正文。'): void {
  mkdirSync(dirPath, { recursive: true })
  writeFileSync(path.join(dirPath, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`, 'utf8')
}

/** 项目根 = <projectPath>/.anfogame/skills；anfogame 全局 = <home>/.anfogame/skills；agents 通用 = <home>/.agents/skills。 */
function rootDir(source: 'project' | 'anfogame' | 'agents'): string {
  if (source === 'project') return path.join(projectPath, '.anfogame', 'skills')
  if (source === 'anfogame') return path.join(homeDir, '.anfogame', 'skills')
  return path.join(homeDir, '.agents', 'skills')
}

describe('scanSkills（发现与优先级）', () => {
  it('三根目录全部扫描，来源标记正确', () => {
    writeSkill(path.join(rootDir('project'), 'p1'), 'p1', '项目技能')
    writeSkill(path.join(rootDir('anfogame'), 'a1'), 'a1', 'anfogame 全局技能')
    writeSkill(path.join(rootDir('agents'), 'g1'), 'g1', 'agents 通用技能')
    const { entries, skipped } = scanSkills(skillsRoots(projectPath, homeDir))
    expect(skipped).toEqual([])
    const byName = new Map(entries.map((e) => [e.parsed.metadata.name, e]))
    expect(byName.get('p1')?.source).toBe('project')
    expect(byName.get('a1')?.source).toBe('anfogame')
    expect(byName.get('g1')?.source).toBe('agents')
  })

  it('同名技能按根优先级先到先得（项目 > anfogame > agents）', () => {
    writeSkill(path.join(rootDir('project'), 'shared'), 'shared', '项目版')
    writeSkill(path.join(rootDir('agents'), 'shared'), 'shared', '通用版')
    const { entries } = scanSkills(skillsRoots(projectPath, homeDir))
    const shared = entries.find((e) => e.parsed.metadata.name === 'shared')!
    expect(shared.source).toBe('project')
    expect(shared.parsed.metadata.description).toBe('项目版')
    expect(entries.filter((e) => e.parsed.metadata.name === 'shared')).toHaveLength(1)
  })

  it('坏 skill 隔离进 skipped，其余照常', () => {
    writeSkill(path.join(rootDir('project'), 'good'), 'good', '好的')
    // 缺 description（Agent Skills 规范必填）→ 严格解析拒绝
    mkdirSync(path.join(rootDir('project'), 'bad'), { recursive: true })
    writeFileSync(path.join(rootDir('project'), 'bad', 'SKILL.md'), '---\nname: bad\n---\n正文\n', 'utf8')
    const { entries, skipped } = scanSkills(skillsRoots(projectPath, homeDir))
    expect(entries.map((e) => e.parsed.metadata.name)).toEqual(['good'])
    expect(skipped).toHaveLength(1)
    expect(skipped[0]?.dir).toBe(path.join(rootDir('project'), 'bad'))
  })

  it('根不存在 / 目录无 SKILL.md / 散落文件：安静忽略', () => {
    mkdirSync(rootDir('agents'), { recursive: true })
    writeFileSync(path.join(rootDir('agents'), 'loose.md'), '不是技能目录', 'utf8')
    mkdirSync(path.join(rootDir('agents'), 'empty-dir'), { recursive: true })
    const { entries, skipped } = scanSkills(skillsRoots(projectPath, homeDir))
    expect(entries).toEqual([])
    expect(skipped).toEqual([])
  })
})

describe('SkillsController（索引与注入面）', () => {
  it('views 投影 name/description/source', () => {
    writeSkill(path.join(rootDir('project'), 'p1'), 'p1', '项目技能')
    expect(controller.views()).toEqual([{ name: 'p1', description: '项目技能', source: 'project' }])
  })

  it('buildIndexSection：有技能输出 <available_skills> 块；无技能返回 null', () => {
    expect(controller.buildIndexSection()).toBeNull()
    writeSkill(path.join(rootDir('project'), 'p1'), 'p1', '项目技能')
    const section = controller.buildIndexSection()!
    expect(section.startsWith('<available_skills>')).toBe(true)
    expect(section).toContain('- p1: 项目技能')
    expect(section.endsWith('</available_skills>')).toBe(true)
  })

  it('beforeRunHook：无技能 undefined；有技能返回 appendContext', () => {
    expect(controller.beforeRunHook()).toBeUndefined()
    writeSkill(path.join(rootDir('project'), 'p1'), 'p1', '项目技能')
    const result = controller.beforeRunHook()
    expect(result).toBeDefined()
    expect(result?.appendContext).toContain('<available_skills>')
  })

  it('views/skipped 分离：坏技能不进 views（调用方按需 warn）', () => {
    mkdirSync(path.join(rootDir('project'), 'bad'), { recursive: true })
    writeFileSync(path.join(rootDir('project'), 'bad', 'SKILL.md'), '---\nname: bad\n---\n正文\n', 'utf8')
    expect(controller.views()).toEqual([])
    expect(controller.list().skipped).toHaveLength(1)
  })
})

describe('load_skill 工具', () => {
  it('工具名常量 + 有效名返回全文（name/description/instructions）', async () => {
    writeSkill(path.join(rootDir('project'), 'godot-basics'), 'godot-basics', 'Godot 基础规范', '使用 res:// 相径。')
    const tool = controller.buildLoadSkillTool()
    expect(tool.name).toBe(LOAD_SKILL_TOOL_NAME)
    const result = (await tool.execute({ name: 'godot-basics' }, { agentId: 't', iteration: 0 })) as {
      isError?: boolean
      output?: { name: string; description: string; instructions: string }
    }
    expect(result.isError).toBeUndefined()
    expect(result.output).toEqual({
      name: 'godot-basics',
      description: 'Godot 基础规范',
      instructions: expect.stringContaining('res://')
    })
  })

  it('未知名 → isError 结构化结果', async () => {
    const tool = controller.buildLoadSkillTool()
    const result = (await tool.execute({ name: 'nope' }, { agentId: 't', iteration: 0 })) as {
      isError?: boolean
      output?: { error?: string }
    }
    expect(result.isError).toBe(true)
    expect(result.output?.error).toContain('nope')
  })

  it.each(['../evil', '.', '..', '.hidden', 'a/b', 'a\\b', ''])('名字监禁：拒绝 %j', async (name) => {
    const tool = controller.buildLoadSkillTool()
    const result = (await tool.execute({ name }, { agentId: 't', iteration: 0 })) as { isError?: boolean }
    expect(result.isError).toBe(true)
  })

  it('新鲜度：改写 SKILL.md 后下一次调用即取新值（每调用重扫）', async () => {
    const skillDir = path.join(rootDir('project'), 'live')
    writeSkill(skillDir, 'live', '旧描述')
    const tool = controller.buildLoadSkillTool()
    await tool.execute({ name: 'live' }, { agentId: 't', iteration: 0 })
    writeSkill(skillDir, 'live', '新描述')
    const result = (await tool.execute({ name: 'live' }, { agentId: 't', iteration: 0 })) as {
      output?: { description: string }
    }
    expect(result.output?.description).toBe('新描述')
  })
})

describe('skillsRoots（优先级即数组顺序）', () => {
  it('项目 > anfogame > agents，路径锚点正确', () => {
    const roots: SkillRoot[] = skillsRoots('P', 'H')
    expect(roots.map((r) => r.source)).toEqual(['project', 'anfogame', 'agents'])
    expect(roots[0]?.dir).toBe(path.join('P', '.anfogame', 'skills'))
    expect(roots[1]?.dir).toBe(path.join('H', '.anfogame', 'skills'))
    expect(roots[2]?.dir).toBe(path.join('H', '.agents', 'skills'))
  })
})
