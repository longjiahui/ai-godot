/**
 * M1 工具定义：项目实体（G3）与 test_run（G2 地基）。
 * editor_* 与 godot-ai 翻译工具在 editor.ts（依赖上游协议）。
 * 参数 schema 的 SSOT 在 schemas.ts（零依赖，供壳侧 createTool 派生），此处只做注册与执行。
 */

import { getProject, listProjects } from '../db/repos'
import { createProjectFromTemplate } from '../godot/project'
import { runProjectTests } from '../godot/test_runner'
import { TOOL_DESCRIPTIONS, emptyArgs, projectCreateArgs, projectInfoArgs, testRunArgs, type ProjectCreateArgs, type ProjectInfoArgs, type TestRunArgs } from './schemas'
import type { ToolContext, ToolRegistry } from './registry'

export function registerProjectTools(registry: ToolRegistry): void {
  registry.register({
    name: 'project_create',
    description: TOOL_DESCRIPTIONS.project_create,
    inputSchema: projectCreateArgs,
    async run(ctx: ToolContext, args: ProjectCreateArgs) {
      return createProjectFromTemplate(ctx.db, ctx.cfg, { name: args.name, targetPath: args.path })
    }
  })

  registry.register({
    name: 'project_list',
    description: TOOL_DESCRIPTIONS.project_list,
    inputSchema: emptyArgs,
    async run(ctx: ToolContext) {
      return { projects: listProjects(ctx.db) }
    }
  })

  registry.register({
    name: 'project_info',
    description: TOOL_DESCRIPTIONS.project_info,
    inputSchema: projectInfoArgs,
    async run(ctx: ToolContext, args: ProjectInfoArgs) {
      return { project: getProject(ctx.db, args.projectId) }
    }
  })

  registry.register({
    name: 'test_run',
    description: TOOL_DESCRIPTIONS.test_run,
    inputSchema: testRunArgs,
    async run(ctx: ToolContext, args: TestRunArgs) {
      const project = getProject(ctx.db, args.projectId)
      return runProjectTests(ctx.cfg, project, args.testScript ?? 'res://tests/test_runner.gd')
    }
  })
}
