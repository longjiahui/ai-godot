/**
 * 工具定义：test_run（G2 地基）。
 * 项目实体面已收敛到壳专用 /projects HTTP 面（本项目 id 缺省语义见 project-scope.ts）；
 * editor_* 与 godot-ai 翻译工具在 editor.ts（依赖上游协议）。
 * 参数 schema 的 SSOT 在 schemas.ts（供壳侧 createTool 派生），此处只做注册与执行。
 */

import { getProject } from '../db/repos'
import { runProjectTests } from '../godot/test_runner'
import { TOOL_DESCRIPTIONS, testRunArgs, type TestRunArgs } from './schemas'
import { projectScopeFrom, resolveToolProjectId } from './project-scope'
import type { ToolContext, ToolRegistry } from './registry'

export function registerCoreTools(registry: ToolRegistry): void {
  registry.register({
    name: 'test_run',
    description: TOOL_DESCRIPTIONS.test_run,
    inputSchema: testRunArgs,
    projectIdFrom: projectScopeFrom,
    async run(ctx: ToolContext, args: TestRunArgs) {
      const project = getProject(ctx.db, resolveToolProjectId(ctx, args.projectId))
      return runProjectTests(ctx.cfg, project, args.testScript ?? 'res://tests/test_runner.gd')
    }
  })
}
