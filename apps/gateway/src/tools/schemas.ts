/**
 * 工具契约 SSOT：全部聚合工具的参数 schema 与名称常量。
 * 零运行时依赖（仅 zod）——供 registry 注册、MCP/HTTP 面与壳侧 createTool 定义
 * （@anfogame/gateway/schema 经 workspace 引用）共同派生，杜绝 schema 复制；
 * drift 由壳侧契约测试锁定（apps/shell/tests/gateway-tools.contract.test.ts）。
 * 参数 schema 一律 .strict()（拒绝未知字段）；run 参数类型从 schema 推导，不手写断言。
 */

import path from 'node:path'
import { z } from 'zod'

/**
 * 聚合工具面名称全集（顺序即注册顺序）；registry 注册面与此对齐。
 * 项目实体面已收敛到壳专用 /projects HTTP 面：MCP/壳内 chat 均在「既有项目」上迭代
 * （建项目/登记是壳 UI 概念，PLAN G2/G4 口径 2026-12-02 收敛）。
 */
export const TOOL_NAMES = [
  'test_run',
  'editor_start',
  'editor_stop',
  'editor_status',
  'editor_call'
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

/** 项目目录绝对路径（register/template 创建目标；相对路径无 cwd 语义，一律拒绝）。 */
export const projectDirArgs = z
  .string()
  .min(1)
  .refine((v) => path.isAbsolute(v), 'dir 必须是绝对路径')

export const testRunArgs = z
  .object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe('项目 id；缺省 = gateway 全局选中项目（未选中时报 E_PROJECT_NOT_SELECTED）'),
    testScript: z
      .string()
      .min(1)
      .regex(/^res:\/\//, '必须是 res:// 开头的项目内路径')
      .optional()
      .describe('res:// 测试脚本路径；缺省 res://tests/test_runner.gd')
  })
  .strict()

export const emptyArgs = z.object({}).strict()

const COMMAND_RE = /^[a-z][a-z0-9_]*$/

export const editorCallArgs = z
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

export const projectIdArgs = z
  .object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe('项目 id；缺省 = gateway 全局选中项目（未选中时报 E_PROJECT_NOT_SELECTED）')
  })
  .strict()

/** 名称 → schema 映射（registry 注册与契约测试共用）。 */
export const TOOL_SCHEMAS: Readonly<Record<ToolName, z.ZodType>> = {
  test_run: testRunArgs,
  editor_start: projectIdArgs,
  editor_stop: emptyArgs,
  editor_status: emptyArgs,
  editor_call: editorCallArgs
}

/** 名称 → 描述（MCP tools/list、HTTP /tools 与壳侧 createTool 共用的契约面）。 */
export const TOOL_DESCRIPTIONS: Readonly<Record<ToolName, string>> = {
  test_run:
    '在指定项目上跑 headless 测试（默认 res://tests/test_runner.gd，必须是项目内 res:// 路径；projectId 缺省 = 全局选中项目）。判定 = 退出码 0 且输出含 TESTS 摘要且 failed=0 且 passed>0；失败抛 E_TEST_FAILED（含输出尾迹）。',
  editor_start:
    '启动项目的 headless 编辑器（godot --headless --editor，GODOT_AI_ALLOW_HEADLESS=1；projectId 缺省 = 全局选中项目）并由 gateway 看护常驻，等 godot-ai 会话握手就绪 + readiness=ready 后返回。同一时间只看护一个项目，换项目自动停旧实例。',
  editor_stop: '停止当前被看护的 headless 编辑器（按显式 PID 终止并连带其子进程树，R6）。',
  editor_status: '查询看护状态：编辑器进程 / godot-ai 会话（握手、readiness、编辑器 pid）。',
  editor_call:
    '向被看护编辑器的 godot-ai 会话发送一条插件命令（snake_case，如 get_editor_state / create_scene / save_scene / run_tests / run_project / stop_project）。op 契约以上游 docs/TOOLS.md 为准；headless 下截图类产空图。返回上游信封 data 与 readiness。响应腿超时按命令超时表（长耗时命令已内置），可用 timeoutMs 覆盖。'
}

export type TestRunArgs = z.infer<typeof testRunArgs>
export type EditorCallArgs = z.infer<typeof editorCallArgs>
export type ProjectIdArgs = z.infer<typeof projectIdArgs>
