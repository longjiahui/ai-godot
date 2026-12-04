# agent 预览能力（snapshot 工具组 + 图像通道 lift）

> 2026-12-04 落地。调研结论存 Mnemon Documents `7e9734fc`（渲染层/通道层判决、R2 实验、坑清单）。
> 语义：为双驾驶者（外部 MCP agent / 壳内 chat agent）提供「模型预览 + 场景预览 + 运行帧」的
> 视觉自检闭环——工具结果携带真实渲染 PNG，经 lift 通道进模型多模态上下文。

## 1. 渲染层（三条通道）

| 工具 | 语义 | 渲染体 |
|---|---|---|
| `snapshot_scene` | 项目内场景（`.tscn/.scn`）出 PNG | **独立 Godot 渲染进程**（viewer.gd，`-s` SceneTree 脚本）实例化场景：2D 跟随启用的 `Camera2D`（入树自动接管视口），无相机按可见内容（Sprite2D/TileMapLayer/Control）包围盒 zoom-to-fit；3D 跟随相机，无相机 AABB 合并 → 3/4 视角相机 fit + 默认平行光。实例化执行 `_ready`/autoload（与编辑器打开场景同语义） |
| `snapshot_asset` | 模型资产（`.glb/.gltf/.obj/.stl`）出 PNG | 同 viewer：GLB/gltf 加载为场景、obj/stl 为网格（Mesh→MeshInstance3D 包裹）；AABB fit + 平行光 |
| `game_frame` | 当前场景运行帧 | **headless 编辑器编排**：`run_project(autosave=false)` → 轮询 `game_capture_ready` → `take_screenshot(source=game)` → `stop_project`。像素来自 project_run 拉起带渲染的游戏进程（R2 实验实证 headless 编辑器下可行；helper autoload 为项目注入标配）。与壳内实机试玩（embed 收编）互不影响——独立短暂运行，任务栏短暂出现属预期 |

viewer 资产 = `apps/gateway/godot/snapshot/viewer.gd`（gateway 自有，零用户项目侵入）；画布在脚本内统一收口 `1024x640`（项目窗口设置会覆盖 CLI `--resolution`，实测坑）；off-screen（`--position 4000,4000`）+ `--borderless`；stdout 单行 `SNAP_RESULT:{json}` 出口（sand3d runner 同款协议）；退出码 0/1/2/3（3=无可渲染内容 → `E_SNAPSHOT_EMPTY`）。

关键事实（勿回退）：`--headless` 下任何 viewport 捕获都产空图（dummy renderer，上游 `editor_screenshot` viewport/viewport_2d/cinematic 同样不可用，源码内五处守卫）；**渲染必须由带渲染进程承担**（PLAN 灵魂机制 3）。

## 2. 工具面契约（SSOT = schemas.ts + openapi.yml 同提交）

公共参数：`maxResolution`（256–2048 int，默认 768——viewer 内长边等比下采样）、`includeImage`（默认 true；false 仅回路径省上下文预算）。

返回形状：`{ path, width, height, bytes, durationMs, image: { data: canonical base64, mediaType: 'image/png' } | null }`（game_frame 另有 `staleFrame` 上游如实标注）。快照落盘 `<项目>/.anfogame/snapshots/`（gateway 元数据区单点 `fs/meta-area.ts`，`.gdignore` 挡导入）。

错误码：`E_SNAPSHOT_NOT_IMPORTED`（asset 缺 `.import`——引导 `editor_call scan_filesystem/reimport`；**不内部 import**，防与常驻 headless 编辑器并发写导入缓存）、`E_SNAPSHOT_EMPTY`、`E_SNAPSHOT_FAILED`、`E_GAMEFRAME_RUN_FAILED` / `E_GAMEFRAME_NOT_READY`（capture_ready 超时或游戏提前退出）/ `E_GAMEFRAME_CAPTURE_EMPTY`。

执行模型：viewer 经 `runGodot`（exec/bounded，超时 45s 树杀）+ **per-project 串行**（promise 链单点）；game_frame 各腿超时复用 editor.ts 超时表量级（run 20s / poll 30s / capture 40s / stop 15s），失败路径 finally 必 stop 收敛。

## 3. 图像通道 lift（SSOT = `apps/gateway/src/tools/image.ts`）

工具结果 `data.image` 合法（MIME 白名单 `image/png` + canonical base64，对齐 DSH 宿主 fail-closed 规则）时：

- **MCP face**（mcp-server.ts）：content = `[{type:'text', c:0 信封（image.data 摘除）}, {type:'image', data, mimeType}]`——模型可见图像输入；不合法/缺失按纯文本回退（不静默）。
- **chat face**（壳 gateway-tools.ts 经 `@anfogame/gateway/image` 导入）：execute 返回 Cline SDK **Form A parts** `[{type:'text',{output:载荷摘除}},{type:'image',data,mediaType}]`。已知陷阱（测试锁定）：字段名必须是 **`data`+`mediaType`**（llms 层识别形态，`{image:dataUrl}` 风格整包退化为 base64 文本）；**isError 结果不夹图**（SDK 对 isError 不做提取）。
- **sand3d_run** 复用同一通道：`render=true` 时读预览 PNG → `data.image`（模型生成 3D 资产后即刻视觉自检）。

宿主边界（外部事实，不在本项目控制面）：DSH 对 image content 做「MIME+base64+模型 `inputModalities` 证明」的 fail-closed 转发，不满足显式占位（轨迹视图渲染真图）；上游 godot-ai 的 Vision Routing（视觉模型转述文本）等价物未实现——文本-only 模型依赖宿主占位语义。

## 4. 测试分层

- **默认集**（bun test，无 Godot）：`tests/snapshot.test.ts`——fake runner / fake supervisor.call 注入：schema 拒绝矩阵、jail、导入前置、结果形状、`parseSnapResult` 收窄、lift 双面投影与字段名陷阱、串行队列、game_frame 编排闭环（成功/未运行/capture 空/stop 失败注记/就绪超时/游戏提前退出）。壳侧 `gateway-tools.contract.test.ts`：Form A parts + isError 不夹图 + 既有 drift 矩阵自动覆盖新工具。
- **门控 E2E**（`ANFOGAME_SNAPSHOT_E2E=1`）：`tests/snapshot.e2e.test.ts`——viewer 真 Godot 出图（2D Polygon2D + 手工最小 GLB headless 导入）；game_frame 全栈（临时项目注入 vendored 插件 + 端口补丁复刻[SSOT=壳 registry.applyPortEnvPatch] + buildRuntime 直驱 editor_start→open_scene→game_frame→editor_stop）。
- 冒烟（手动）：`scripts/mcp-drive.mjs` 传 calls.json 可全链驱动；`pnpm verify` 不含本层。

## 5. 边界与坑（实现期实证）

1. Cline SDK 工具结果图像字段名 `data`/`mediaType`（非 `image`）；isError 不提取；限额 encoded≤5MB/decoded≤6MB/单轮 8MB（超限静默占位——gateway 侧 768px 默认 + includeImage 开关控制预算）。
2. `--resolution` 会被项目窗口设置覆盖（819×480/1600×960 实测漂移）→ viewer 脚本内 `window_set_size` 收口。
3. `-s` 脚本 `quit()` 退出有 ObjectDB 泄漏告警（无害，退出码正确）；主 exe 管道捕获 SNAP_RESULT 已实证（无需 console 变体）。
4. GLB 快照前必须有导入缓存（headless `--import` ~4s 或编辑器 scan 闭环）；`--headless --write-movie` 崩溃（前轮实证）与上游 headless 空图守卫一致。
5. off-screen 窗口仍短暂占任务栏（`--borderless` 减轻）；viewer 与常驻编辑器并发：viewer 只读导入缓存零写入冲突。
6. 注入插件必须套壳同款端口补丁（`applyPortEnvPatch`），否则插件按 EditorSettings 默认端口找不到 gateway capability 记录而自拉上游 Python 服务器（R2 实验首跑教训：三次「假成功」均因驱动未查 editor_start 的 c 码）。补丁注释行必须用 GDScript 的 `#`——写成 `//` 会让 preload 该文件的 plugin.gd 整体静默装死（错误只进编辑器 stderr）。
7. **任何 buildRuntime 直驱场景（含 E2E/脚本）必须 `serveGatewayHttp`**：插件 probe 走 HTTP /godot-ai/status 认证采用；HTTP 面不监听会被误判「ws 端口被占」（mcp.ts 头注释的 M2 教训同款，gateway_tests 夹具再次踩实）。
8. `get_editor_state` 的运行帧字段形状：`is_playing`/`game_capture_ready` 在**顶层**直挂（legacy），`game_status` 对象内是 `active`/`ready` 镜像——两面都读（顶层优先、内层兜底），只读内层会永远 false（game_frame 首版实测）。
9. 严格 EditorSettings（用户全局配置会把部分 GDScript 告警提为 error）下，`var x := <Variant 表达式>` 的推断告警即解析失败——viewer.gd 全部显式标注类型；gateway 自有 GDScript 资产一律避免 `:=` 接 Variant 返回值。
10. 2D 取景覆盖类型：Sprite2D / Polygon2D / TileMapLayer / Control（Control 用 get_global_rect；其余 global_transform × 局部矩形）；未覆盖可绘制类型回落世界原点视角。
