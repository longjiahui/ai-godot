/**
 * 工具契约 SSOT：全部聚合工具的参数 schema 与名称常量。
 * 零运行时依赖（仅 zod）——供 registry 注册、MCP/HTTP 面与壳侧 createTool 定义
 * （@anfogame/gateway/schema 经 workspace 引用）共同派生，杜绝 schema 复制；
 * drift 由壳侧契约测试锁定（apps/shell/tests/gateway-tools.contract.test.ts）。
 * 参数 schema 一律 .strict()（拒绝未知字段）；run 参数类型从 schema 推导，不手写断言。
 */

import { z } from 'zod'

/**
 * 聚合工具面名称全集（顺序即注册顺序）；registry 注册面与此对齐。
 * gateway 是**项目配套**（boot env 绑定单项目，ANFOGAME_ACTIVE_PROJECT_ID/PATH）：
 * 全部工具作用于该项目，无 projectId 入参；项目管理面在壳（manager 页）。
 */
export const TOOL_NAMES = [
  'test_run',
  'editor_start',
  'editor_stop',
  'editor_status',
  'editor_call',
  'editor_docs',
  'sand3d_run',
  'sand3d_docs',
  'snapshot_scene',
  'snapshot_asset',
  'game_frame'
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

export const testRunArgs = z
  .object({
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

/** 项目内相对路径（正斜杠语义；拒绝对路径与 .. 段——越界由 jail 单点再验）。 */
const REL_PATH_RE = /^(?!\/)[^:\\]*$/ // 粗校验：不含反斜杠/盘符/前导斜杠；`..` 段在 jail 层拒

const SAND3D_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/

/** 快照公共参数：分辨率与是否回传图像（图像经 lift 通道进模型上下文；false 仅回路径省 token）。 */
const SNAPSHOT_MAX_RESOLUTION_FIELD = z
  .number()
  .int()
  .min(256)
  .max(2048)
  .optional()
  .describe('快照 PNG 长边像素上限（默认 768；超长边等比下采样，控制上下文预算）')
const SNAPSHOT_INCLUDE_IMAGE_FIELD = z
  .boolean()
  .optional()
  .describe('是否把图像回传进模型上下文（默认 true；false 仅返回落盘路径与元数据）')

export const snapshotSceneArgs = z
  .object({
    scenePath: z
      .string()
      .min(1)
      .max(240)
      .regex(/^(?:res:\/\/)?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:tscn|scn)$/, '必须是项目内相对 .tscn/.scn 路径（可带 res:// 前缀，正斜杠）')
      .describe('场景路径（项目内相对，如 scenes/level.tscn 或 res://scenes/level.tscn）'),
    maxResolution: SNAPSHOT_MAX_RESOLUTION_FIELD,
    includeImage: SNAPSHOT_INCLUDE_IMAGE_FIELD
  })
  .strict()

export const snapshotAssetArgs = z
  .object({
    assetPath: z
      .string()
      .min(1)
      .max(240)
      .regex(/^(?:res:\/\/)?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:glb|gltf|obj|stl)$/, '必须是项目内相对模型路径（.glb/.gltf/.obj/.stl，可带 res:// 前缀，正斜杠）')
      .describe('模型资产路径（项目内相对，如 assets/3d/robot.glb；须已导入）'),
    maxResolution: SNAPSHOT_MAX_RESOLUTION_FIELD,
    includeImage: SNAPSHOT_INCLUDE_IMAGE_FIELD
  })
  .strict()

export const gameFrameArgs = z
  .object({
    maxResolution: SNAPSHOT_MAX_RESOLUTION_FIELD,
    includeImage: SNAPSHOT_INCLUDE_IMAGE_FIELD
  })
  .strict()

export const sand3dRunArgs = z
  .object({
    name: z
      .string()
      .regex(SAND3D_NAME_RE, 'name 必须匹配 [a-z][a-z0-9_-]*')
      .describe('基名：assembly 名与文件名（<dir>/<name>.py、<dir>/<name>.glb、预览 <name>.png）'),
    program: z
      .string()
      .min(1)
      .max(200_000)
      .optional()
      .describe('完整 s3d 程序源码（须定义顶层 def build(): 并 return s3d 根对象；与 programPath 二选一）'),
    programPath: z
      .string()
      .min(1)
      .max(240)
      .regex(REL_PATH_RE, '必须是项目内相对路径')
      .optional()
      .describe('重跑已落盘程序（相对项目根，如 assets/3d/robot.py；与 program 二选一）'),
    dir: z
      .string()
      .min(1)
      .max(240)
      .regex(REL_PATH_RE, '必须是项目内相对路径')
      .optional()
      .describe('落盘目录（相对项目根，默认 assets/3d）'),
    formats: z
      .array(z.enum(['glb', 'obj', 'stl']))
      .min(1)
      .max(3)
      .optional()
      .describe('导出格式（默认 ["glb"]）'),
    render: z.boolean().optional().describe('渲染预览 PNG（默认 true，落 .anfogame/sand3d/<name>.png）')
  })
  .strict()
  .refine((a) => (a.program !== undefined) !== (a.programPath !== undefined), {
    message: 'program 与 programPath 必须二选一'
  })

export const sand3dDocsArgs = z
  .object({
    topic: z
      .enum(['api', 'guidelines', 'guides'])
      .describe('api=全部动词签名与词汇规则；guidelines=多部件组装八规则；guides=技巧篇目（配 guide 读单篇，缺省读索引）'),
    guide: z
      .string()
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'guide 必须匹配篇目名（小写字母/数字/连字符）')
      .optional()
      .describe('guides 单篇篇目名（索引见 topic=guides）')
  })
  .strict()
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

/**
 * editor_docs 篇目面 = curated 投影：topic 清单与一句话用途（schema describe / 工具 description /
 * editor.ts index 分支三方共用本表，杜绝话题语义多处手写）；topic→文件映射写死在 editor.ts，
 * 无路径参数、零穿越面。升级 vendored godot-ai 版本时需核对上游篇目增删并同步此处。
 */
export const EDITOR_DOCS_TOPICS = [
  'index',
  'tools',
  'tool-surface',
  'testing',
  'animation-recipes',
  'shader',
  'visual-shader'
] as const

export type EditorDocsTopic = (typeof EDITOR_DOCS_TOPICS)[number]

export const EDITOR_DOCS_TOPIC_SUMMARIES: Readonly<Record<EditorDocsTopic, string>> = {
  index: '篇目清单',
  tools: '全部命令清单与用法（TOOLS.md，约 13k tokens，首次用 editor_call 前建议读）',
  'tool-surface': 'MCP 工具名与 WS 插件命令名映射规则（batch_execute 内用插件命令名）',
  testing: '测试套件编写指南与 McpTestSuite API',
  'animation-recipes': '动画配方（bounce/orbit/sweep/drift 关键帧技法）',
  shader: '原始 .gdshader 着色器编写（material_manage op 表）',
  'visual-shader': '可视化着色器编写'
}

const EDITOR_DOCS_TOPIC_LIST = Object.entries(EDITOR_DOCS_TOPIC_SUMMARIES)
  .map(([t, s]) => `${t}=${s}`)
  .join('；')

export const editorDocsArgs = z
  .object({
    topic: z.enum(EDITOR_DOCS_TOPICS).describe(EDITOR_DOCS_TOPIC_LIST)
  })
  .strict()

/** 名称 → schema 映射（registry 注册与契约测试共用）。 */
export const TOOL_SCHEMAS: Readonly<Record<ToolName, z.ZodType>> = {
  test_run: testRunArgs,
  editor_start: emptyArgs,
  editor_stop: emptyArgs,
  editor_status: emptyArgs,
  editor_call: editorCallArgs,
  editor_docs: editorDocsArgs,
  sand3d_run: sand3dRunArgs,
  sand3d_docs: sand3dDocsArgs,
  snapshot_scene: snapshotSceneArgs,
  snapshot_asset: snapshotAssetArgs,
  game_frame: gameFrameArgs
}

/** 名称 → 描述（MCP tools/list、HTTP /tools 与壳侧 createTool 共用的契约面）。 */
export const TOOL_DESCRIPTIONS: Readonly<Record<ToolName, string>> = {
  test_run:
    '在 boot 绑定项目上跑 headless 测试（默认 res://tests/test_runner.gd，必须是项目内 res:// 路径）。判定 = 退出码 0 且输出含 TESTS 摘要且 failed=0 且 passed>0；失败抛 E_TEST_FAILED（含输出尾迹）。',
  editor_start:
    '启动 boot 绑定项目的 headless 编辑器（godot --headless --editor，GODOT_AI_ALLOW_HEADLESS=1）并由 gateway 看护常驻，等 godot-ai 会话握手就绪 + readiness=ready 后返回。同一时间只看护一个项目。',
  editor_stop: '停止当前被看护的 headless 编辑器（按显式 PID 终止并连带其子进程树，R6）。',
  editor_status: '查询看护状态：编辑器进程 / godot-ai 会话（握手、readiness、编辑器 pid）。',
  editor_call:
    '向被看护编辑器的 godot-ai 会话发送一条插件命令（snake_case，如 get_editor_state / create_scene / save_scene / run_tests / run_project / stop_project）。op 契约以上游 docs/TOOLS.md 为准；headless 下截图类产空图。返回上游信封 data 与 readiness。响应腿超时按命令超时表（长耗时命令已内置），可用 timeoutMs 覆盖。',
  editor_docs:
    '按需读取 vendored godot-ai 上游文档（命令契约权威，与 vendored 插件同源同版本，不依赖编辑器运行）。' +
    EDITOR_DOCS_TOPIC_LIST + '。',
  sand3d_run:
    '用 sand3d 写 3D 模型并导出到当前项目（GLB 等），程序源码落盘为 SSOT。program 须为完整 Python 源码：文件内 import sand3d as s3d；定义顶层 def build(): 并 return 根对象（s3d.assembly/group/部件）；单位毫米；先 plan 后 parts，部件/棱面按名引用，禁手算坐标。迭代改模型：外部改文件后传 programPath 重跑（省 token），或整体重传 program。成功返回 programPath/exports[{format,path,bytes}]/preview（PNG，人工与多模态自检用）；GLB 落盘后经 editor_call 触发 filesystem scan/reimport 导入 Godot。程序抛错 → E_SAND3D_PROGRAM_FAILED（含 traceback 尾部，修正后重跑）；环境未就绪 → E_SAND3D_ENV_MISSING（先 pnpm sand3d:setup）。写程序前建议 sand3d_docs 读 api。',
  sand3d_docs:
    '按需读取 vendored 的 sand3d 官方文档：topic=api 全部动词签名与词汇规则（约 11k tokens，写复杂程序/组装前读）；topic=guidelines 多部件组装八规则（约 5k tokens）；topic=guides 技巧篇目索引（水/火/树/地形/玻璃/有机形态等，缺省 guide 读索引），guide=<篇目名> 读单篇（100-700 tokens）。',
  snapshot_scene:
    '对项目内场景（.tscn/.scn）出真实渲染快照 PNG（独立 Godot 渲染进程实例化场景，非编辑器截图）。2D 取景：跟随场景内启用的 Camera2D，无相机则按可见内容（Sprite2D/Polygon2D/TileMap/Control）包围盒取全貌；3D 取景：跟随场景内相机，无相机按内容 AABB 自动框取并注入平行光。实例化执行 _ready 与 autoload（与编辑器打开场景同语义）。返回 path/width/height/bytes/durationMs 与 image（base64 PNG，直接进你的视觉上下文，用于自检布局、颜色与构图）。失败码：E_SNAPSHOT_EMPTY（无可渲染内容）、E_SNAPSHOT_FAILED（渲染进程失败）、E_TIMEOUT。',
  snapshot_asset:
    '对项目内模型资产（.glb/.gltf/.obj/.stl）出真实渲染快照 PNG（独立 Godot 渲染进程加载资产，AABB 自动取景 + 默认平行光，3/4 视角）。GLB/gltf 加载为场景，obj/stl 加载为网格。返回 path/width/height/bytes/durationMs 与 image（base64 PNG，直接进你的视觉上下文，用于自检模型形状与材质观感）。资产须已导入（sand3d_run 产物先经 editor_call scan_filesystem 刷新导入）；未导入抛 E_SNAPSHOT_NOT_IMPORTED；无可渲染内容抛 E_SNAPSHOT_EMPTY。',
  game_frame:
    '当前场景的运行帧自检：编排 run_project(autosave=false) → 轮询 game_capture_ready → take_screenshot(source=game) → stop_project，一次调用拿运行中游戏真实画面（menus/粒子/运行时 UI 等只存在于运行期的内容）。要求当前场景可运行且项目含 godot-ai 游戏侧 autoload（配套项目默认注入）；与壳内实机试玩互不影响（独立短暂运行，任务栏短暂出现属预期）。返回同 snapshot（path/width/height/bytes + image 进视觉上下文）。失败码：E_GAMEFRAME_RUN_FAILED（启动失败，先 editor_start）、E_GAMEFRAME_NOT_READY（capture 就绪超时，查 logs_read source=game）、E_GAMEFRAME_CAPTURE_EMPTY（捕获无图像）。编排闭环内必 stop，失败路径同样收敛。'
}

export type TestRunArgs = z.infer<typeof testRunArgs>
export type EditorCallArgs = z.infer<typeof editorCallArgs>
export type EditorDocsArgs = z.infer<typeof editorDocsArgs>
export type Sand3dRunArgs = z.infer<typeof sand3dRunArgs>
export type Sand3dDocsArgs = z.infer<typeof sand3dDocsArgs>
export type SnapshotSceneArgs = z.infer<typeof snapshotSceneArgs>
export type SnapshotAssetArgs = z.infer<typeof snapshotAssetArgs>
export type GameFrameArgs = z.infer<typeof gameFrameArgs>
