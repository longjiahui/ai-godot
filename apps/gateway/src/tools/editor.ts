/**
 * editor_* 工具：headless 看护生命周期 + godot-ai op 通用翻译（TS MCP 面）。
 * op 契约 SSOT = vendored 上游命令注册表（vendor/godot-ai plugin.gd / docs/TOOLS.md），本文件不复制清单。
 */

import { ErrorCode, GatewayError } from '../errors'
import type { Runtime } from '../runtime'
import { TOOL_DESCRIPTIONS, editorCallArgs, emptyArgs, projectIdArgs, type EditorCallArgs, type ProjectIdArgs } from './schemas'
import type { ToolRegistry } from './registry'

/**
 * 长耗时（deferred）命令的响应腿超时表：取上游插件侧 deferred 预算加裕量
 * （dispatcher.gd:35-51 DEFERRED_TIMEOUT_MS_BY_COMMAND；client 操作 80s =
 * client_job_owner.gd:29-30；run_tests 300s = tests/integration testing.py 预算）。
 * shortcut: 数字为上游预算的手工投影，上游改表需同步；上游提供机器可读清单时改为生成。
 * 表外命令回落 10s 默认，调用方可用 timeoutMs 覆盖。
 */
const TIMEOUT_MS_BY_COMMAND: Readonly<Record<string, number>> = {
  create_script: 8_000,
  write_file: 8_000,
  stop_project: 8_000,
  run_project: 12_000,
  game_debug_control: 10_000,
  game_eval: 20_000,
  game_command: 20_000,
  take_screenshot: 40_000,
  check_client_status: 40_000,
  scan_filesystem: 40_000,
  run_tests: 320_000
}

export function registerEditorTools(registry: ToolRegistry, runtime: Runtime): void {
  registry.register({
    name: 'editor_start',
    description: TOOL_DESCRIPTIONS.editor_start,
    inputSchema: projectIdArgs,
    async run(_ctx, args: ProjectIdArgs) {
      const project = getProjectRow(runtime, args.projectId)
      return runtime.supervisor.start(project)
    }
  })

  registry.register({
    name: 'editor_stop',
    description: TOOL_DESCRIPTIONS.editor_stop,
    inputSchema: emptyArgs,
    async run(_ctx) {
      await runtime.supervisor.stop()
      return { stopped: true }
    }
  })

  registry.register({
    name: 'editor_status',
    description: TOOL_DESCRIPTIONS.editor_status,
    inputSchema: emptyArgs,
    async run(_ctx) {
      return runtime.supervisor.status()
    }
  })

  registry.register({
    name: 'editor_call',
    description: TOOL_DESCRIPTIONS.editor_call,
    inputSchema: editorCallArgs,
    async run(_ctx, args: EditorCallArgs) {
      const timeoutMs = args.timeoutMs ?? TIMEOUT_MS_BY_COMMAND[args.command]
      return runtime.supervisor.call(args.command, args.params ?? {}, timeoutMs)
    }
  })
}

function getProjectRow(runtime: Runtime, projectId: string) {
  const row = runtime.getProject(projectId)
  if (row === undefined) throw new GatewayError(ErrorCode.ProjectNotFound, `项目不存在: ${projectId}`)
  return row
}
