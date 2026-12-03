# sand3d · 3D 资产生成模块（gateway 工具面，2026-12-03 落地）

sand3d（Apache-2.0，github.com/Sandflow-ai/sand3d）= LLM 写 Python 程序 → bpy 建模 → 导出 GLB/URDF/USDA/IFC/OBJ/STL。本模块把它作为 gateway 聚合工具面的新工具组接入，双驾驶者（外部 MCP agent / 壳内 chat）平等可用，形成「写 s3d 程序 → GLB 落项目 assets → Godot 导入可用」的 3D 资产管线。选型与范围经三轮澄清收敛（2026-12-03）。

## 工具面

| 工具 | 语义 |
|---|---|
| `sand3d_run` | 程序源码（或重跑已落盘程序）→ runner 有界执行 → GLB/obj/stl 导出 + 可选 Cycles 预览 PNG，一次返回全部产物路径 |
| `sand3d_docs` | 按需读 vendored 官方文档：api（全部动词签名 ~11k tokens）/ guidelines（组装八规则）/ guides（技巧篇目，guide 参数读单篇） |

契约 SSOT 与全部工具一致 = `apps/gateway/src/tools/schemas.ts`（zod `.strict()` + TOOL_NAMES/SCHEMAS/DESCRIPTIONS）；openapi.yml enum 与生成物同一提交（contract:gen/check）；壳侧 `buildGatewayTools` 自动派生零改动。错误码：`E_SAND3D_ENV_MISSING`（venv/runner 未就绪，fail-fast 带 `pnpm sand3d:setup` 指引）、`E_SAND3D_PROGRAM_FAILED`（程序语法/运行时错误，traceback 尾部并入 message 供模型自纠）、`E_SAND3D_DOCS_MISSING`（篇目缺失，message 带可选篇目清单）。执行超时复用既有 `E_TIMEOUT`（message label=sand3d runner）。

## sand3d_run 契约要点

- `name`（必传，`[a-z][a-z0-9_-]*`）= assembly 名与文件基名；`program`（完整源码）/ `programPath`（项目内已有程序，重跑省 token）**二选一**（refine 强制）。
- `dir`（默认 `assets/3d`）：落盘目录，项目内相对路径；**程序与产物同目录同基名** `<dir>/<name>.py|.glb`——程序是 SSOT 必进用户项目 git，GLB 是锁定派生物也进 git（克隆即用，重生成需环境）。
- `formats`（默认 `["glb"]`，白名单 glb/obj/stl）；`render`（默认 true）→ 预览 PNG 落 `<项目>/.anfogame/sand3d/<name>.png`（gateway 元数据区，`.gdignore` 由工具幂等兜底挡 Godot 导入）。
- 返回：`{ programPath, exports[{format,path,bytes}], preview{path,renderer}|null, durationMs }`，路径全部为项目相对正斜杠。
- 预览图供人工查看与多模态模型自检；壳内 chat 纯文本工具面不回传图像（返回路径 + renderer 元数据）。

## 运行时与执行模型

- **环境**：`apps/gateway/sand3d/`（`pyproject.toml` requires-python `==3.13.*`，依赖 `sand3d==1.7.*` → bpy 5.2 LTS wheel；`uv.lock` = 依赖版本 SSOT 进 git）。准备 = `pnpm sand3d:setup`（幂等）：uv 解析链（`ANFOGAME_SAND3D_UV` → PATH）→ `uv python install 3.13` → `uv sync` → 冒烟 `import sand3d`。`.venv` 不进 git（.gitignore）。bpy wheel ~300MB 一次性下载（本机走代理）。
- **执行**：每次 run 冷起有界子进程（`.venv/Scripts/python.exe runner.py …`，`src/sand3d/runner.ts` 经 `src/exec/bounded.ts` 执行——超时按显式 PID 树杀 + kill 后宽限期收敛 + stdout/stderr 各 64KB 尾部缓冲，R6 同款；超时默认 120s，`ANFOGAME_SAND3D_TIMEOUT_MS` 覆盖）。不做常驻 worker（bpy import 秒级开销可接受，换无状态零看护）。
- **结果通道**：runner.py 以单行 `SAND3D_RESULT:{json}` 写 stdout 末尾（程序自身 print/bpy 日志照常先行），gateway 从尾部向前找标记解析（`parseRunnerResult` 全量收窄，形状违约 = 无有效结果，stdout/stderr 尾迹随错误返回）。
- **通用有界执行抽取**：`TailBuffer`/`killProcessTree`/`runBounded` 已从 `godot/bin.ts` 抽至 `src/exec/bounded.ts`；`godot/bin.ts` re-export 维持既有导入面并保留 `runGodot` 薄包装（label='Godot'），sand3d 以 label='sand3d runner' 复用。

## runner.py（Python 侧契约）

程序须定义顶层 `def build():` 并 return s3d 根对象（assembly/group/部件），文件内自行 `import sand3d as s3d`；单位毫米。runner 职责：读程序（`utf-8-sig` 容 BOM）→ exec → 调 build() → 残留清理 → 白名单格式逐个 `s3d.export` → 渲染预览 → 结果 JSON 出口。导出格式白名单在 runner 侧二次校验（防线纵深）。

- **残留清理（P0 实测教训）**：bpy 默认启动场景自带 `Camera/Cube/Light`（1000W 点光）——不清除会糊爆渲染并干扰场景；exec 前快照场景对象名，build() 后删除快照内残留（程序运行期创建的对象不受影响，s3d 灯光/相机契约保留）。
- **渲染（P0 实测定案）**：Cycles + CPU 低采样（32）512×512（headless 无 GPU 依赖、确定性）；渲染异常降级 Workbench（renderer 字段如实回报）。程序无灯光时注入默认三点光（Sun key + Area fill，能量随包围盒尺度缩放）；`view_transform` 强制 `Standard`（bpy 5.x 默认 AgX 会把中性灰胶片化提亮，预览发灰不可读）；世界底色 0.12 线性中性灰；无相机时按包围盒 3/4 视角自动放置。

## 监禁与信任模型

- **参数路径监禁（R7）**：`dir`/`programPath` 过 schema 粗校验（拒绝对路径/盘符/反斜杠/前导斜杠）后由 `src/fs/jail.ts` 单点复核（resolve + realpath 防符号链接/junction，`E_PATH_ESCAPED`）；`.anfogame` 为项目内保留目录，agent 参数禁入（`assertNotInsideAny`）。预览目录由 gateway 自行写入（name 经 schema 正则限制，无穿越面）。
- **信任模型（显式边界）**：s3d 程序 = 任意 Python 执行，与项目内 GDScript（test_run 执行）同级信任——监禁约束的是 gateway 工具参数路径，**不沙箱 Python 运行时**；程序可 import os 等做任何进程权限内的事，与外部编码 agent 自身能力等价，靠 git 兜底 + 只读审计监督。

## 知识面（vendored docs）

上游 `docs/api.md`、`docs/guidelines.md`、`docs/guides/*.md` 以文本 vendored 进 `apps/gateway/sand3d/docs/`（MANIFEST.md 记录 upstream_version + commit + 逐文件 sha256；升级 sand3d 依赖版本时同步更新）。双驾驶者经 `sand3d_docs` 平等按需读；工具 description 内嵌最小编写规则（build() 契约/单位/命名引用），完整词汇表不进 system prompt（token 经济）。

## Godot 消费闭环

GLB 落项目 assets 后：agent 经 `editor_call` 透传 godot-ai `filesystem_manage` 系列 op（scan/reimport）刷新导入，验证走 `test_run`；零新工具，与既有面一致。GLB 导入为 Godot 原生能力（scene），实例化由 agent 经 editor_call 建场景完成。

## 测试分层

- **默认集**（bun test，无 Python 依赖）：`tests/sand3d.test.ts`——fake runner 注入（`registerSand3dTools(registry, deps)` 显式 DI）覆盖 schema 拒绝 / jail 监禁（`..` 与保留目录）/ 落盘布局与请求装配 / 信封与审计 / `parseRunnerResult` 收窄矩阵 / env fail-fast / docs（临时 vendored 夹具）。
- **门控真环境 E2E**：`tests/sand3d.e2e.test.ts`，仅 `ANFOGAME_SAND3D_E2E=1` 运行（前置 `pnpm sand3d:setup`）——bracket 全链路（GLB + Cycles 预览）+ 真实 vendored docs 读取。`pnpm verify` 不含此层。
