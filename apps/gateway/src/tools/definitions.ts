/**
 * 工具定义：test_run（G2 地基）。
 * gateway 是项目配套（boot env 绑定单项目）：全部工具作用于 runtime.activeProject；
 * editor_* 与 godot-ai 翻译工具在 editor.ts（依赖上游协议）。
 * 参数 schema 的 SSOT 在 schemas.ts（供壳侧 createTool 派生），此处只做注册与执行。
 */

import { runProjectTests } from '../godot/test_runner'
import { TOOL_DESCRIPTIONS, testRunArgs, type TestRunArgs } from './schemas'
import type { ToolContext, ToolRegistry } from './registry'

export function registerCoreTools(registry: ToolRegistry): void {
  registry.register({
    name: 'test_run',
    description: TOOL_DESCRIPTIONS.test_run,
    inputSchema: testRunArgs,
    async run(ctx: ToolContext, args: TestRunArgs) {
      return runProjectTests(ctx.cfg, ctx.activeProject, args.testScript ?? 'res://tests/test_runner.gd')
    }
  })
}
