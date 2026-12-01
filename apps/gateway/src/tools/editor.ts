/**
 * editor_* 工具：headless 看护生命周期 + godot-ai op 通用翻译（TS MCP 面）。
 * op 契约 SSOT = vendored 上游命令注册表（vendor/godot-ai plugin.gd / docs/TOOLS.md），本文件不复制清单。
 */

import { z } from 'zod'
import { ErrorCode, GatewayError } from '../errors'
import type { Runtime } from '../runtime'
import type { ToolRegistry } from './registry'

const COMMAND_RE = /^[a-z][a-z0-9_]*$/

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

const editorCallArgs = z
  .object({
    command: z.string().min(1).max(64).regex(COMMAND_RE, '命令必须是 snake_case').describe('插件命令名（snake_case）'),
    params: z.record(z.string(), z.unknown()).optional().describe('命令参数（上游处理器约定）'),
    timeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(360_000)
      .optional()
      .describe('响应腿超时（缺省按命令超时表，表外命令 10s）')
  })
  .strict()

const projectIdArgs = z
  .object({
    projectId: z.string().min(1).describe('项目 id')
  })
  .strict()

export function registerEditorTools(registry: ToolRegistry, runtime: Runtime): void {
  registry.register({
    name: 'editor_start',
    description:
      '启动项目的 headless 编辑器（godot --headless --editor，GODOT_AI_ALLOW_HEADLESS=1）并由 gateway 看护常驻，等 godot-ai 会话握手就绪 + readiness=ready 后返回。同一时间只看护一个项目，换项目自动停旧实例。',
    inputSchema: projectIdArgs,
    async run(_ctx, args: z.infer<typeof projectIdArgs>) {
      const project = getProjectRow(runtime, args.projectId)
      return runtime.supervisor.start(project)
    }
  })

  registry.register({
    name: 'editor_stop',
    description: '停止当前被看护的 headless 编辑器（按显式 PID 终止并连带其子进程树，R6）。',
    inputSchema: z.object({}).strict(),
    async run(_ctx) {
      await runtime.supervisor.stop()
      return { stopped: true }
    }
  })

  registry.register({
    name: 'editor_status',
    description: '查询看护状态：编辑器进程 / godot-ai 会话（握手、readiness、编辑器 pid）。',
    inputSchema: z.object({}).strict(),
    async run(_ctx) {
      return runtime.supervisor.status()
    }
  })

  registry.register({
    name: 'editor_call',
    description:
      '向被看护编辑器的 godot-ai 会话发送一条插件命令（snake_case，如 get_editor_state / create_scene / save_scene / run_tests / run_project / stop_project）。op 契约以上游 docs/TOOLS.md 为准；headless 下截图类产空图。返回上游信封 data 与 readiness。响应腿超时按命令超时表（长耗时命令已内置），可用 timeoutMs 覆盖。',
    inputSchema: editorCallArgs,
    async run(_ctx, args: z.infer<typeof editorCallArgs>) {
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
