/**
 * M1 工具定义：项目实体（G3）与 test_run（G2 地基）。
 * editor_* 与 godot-ai 翻译工具在 editor.ts（依赖上游协议）。
 * 参数 schema 一律 .strict()（拒绝未知字段）；run 参数类型从 schema 推导，不手写断言。
 */

import { z } from 'zod'
import { getProject, listProjects } from '../db/repos'
import { createProjectFromTemplate } from '../godot/project'
import { runProjectTests } from '../godot/test_runner'
import type { ToolContext, ToolRegistry } from './registry'

const createProjectArgs = z
  .object({
    name: z.string().min(1).max(64).describe('项目显示名'),
    path: z.string().min(1).optional().describe('目标目录绝对路径；缺省放 <LOCALAPPDATA>/anfogame/projects/<name> 下')
  })
  .strict()

const projectInfoArgs = z
  .object({
    projectId: z.string().min(1).describe('项目 id（project_create / project_list 返回）')
  })
  .strict()

const testRunArgs = z
  .object({
    projectId: z.string().min(1).describe('项目 id'),
    testScript: z
      .string()
      .min(1)
      .regex(/^res:\/\//, '必须是 res:// 开头的项目内路径')
      .optional()
      .describe('res:// 测试脚本路径；缺省 res://tests/test_runner.gd')
  })
  .strict()

export function registerProjectTools(registry: ToolRegistry): void {
  registry.register({
    name: 'project_create',
    description:
      '从 minimal-2d 模板创建新 Godot 项目：复制模板 + 注入 godot-ai 插件 + headless import + boot 冒烟，全部通过后才注册入库。返回项目实体。',
    inputSchema: createProjectArgs,
    async run(ctx: ToolContext, args: z.infer<typeof createProjectArgs>) {
      return createProjectFromTemplate(ctx.db, ctx.cfg, { name: args.name, targetPath: args.path })
    }
  })

  registry.register({
    name: 'project_list',
    description: '列出注册表中的全部项目实体（id/name/path/时间戳）。',
    inputSchema: z.object({}).strict(),
    async run(ctx: ToolContext) {
      return { projects: listProjects(ctx.db) }
    }
  })

  registry.register({
    name: 'project_info',
    description: '查询单个项目实体详情（含其 session 数与工具调用数）。',
    inputSchema: projectInfoArgs,
    async run(ctx: ToolContext, args: z.infer<typeof projectInfoArgs>) {
      return { project: getProject(ctx.db, args.projectId) }
    }
  })

  registry.register({
    name: 'test_run',
    description:
      '在指定项目上跑 headless 测试（默认 res://tests/test_runner.gd，必须是项目内 res:// 路径）。判定 = 退出码 0 且输出含 TESTS 摘要且 failed=0 且 passed>0；失败抛 E_TEST_FAILED（含输出尾迹）。',
    inputSchema: testRunArgs,
    async run(ctx: ToolContext, args: z.infer<typeof testRunArgs>) {
      const project = getProject(ctx.db, args.projectId)
      return runProjectTests(ctx.cfg, project, args.testScript ?? 'res://tests/test_runner.gd')
    }
  })
}
