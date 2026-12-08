# anfogame · DESIGN

> 机制与取舍的单一事实来源。只写「仍然为真的机制与取舍」，过程性内容不记录。
> 纲领与里程碑见 [PLAN.md](../../PLAN.md)。

## 1. 仓库布局

```
apps/shell          Electron 壳（electron-vite + Vue 3 + TS）：manager 常驻页 + 多 workspace 窗（项目配套）
  src/main          主进程：窗口流转（launcher/workspace 多实例）、项目配套会话（companion.ts，每项目一套
                    window/silent 两形态：gateway/编辑器/chat/收编；静默 = 无窗常驻，「打开窗口」挂窗升级、
                    关窗仅脱钩）、项目注册表（projects/registry.ts：三模式创建/登记/
                    预检/插件端口补丁/project.json）、Win32 收编、chat 编排（chat/）、godot 受限执行
  src/preload       contextBridge API（契约全部来自 src/shared）
  src/renderer      Vue 双页单 bundle：launcher（manager 页）+ workspace（项目壳页），URL query 区分
  src/shared/ipc.ts IPC 通道与载荷的唯一契约（三端共享，零运行时依赖）
  tests             vitest 纯函数单测（chat 投影/折叠/drift 契约/项目注册表）
apps/gateway        Bun gateway：项目配套聚合工具面（boot env 绑定单项目，ANFOGAME_ACTIVE_PROJECT_*）
  src/godotai       godot-ai TS 翻译层（capability/握手/WS 会话）
  src/editor        headless 编辑器看护（fail-fast E_EDITOR_DOWN）
  src/godot         test_run / 受限进程执行
  src/db            Drizzle schema + repos（sessions/tool_calls/chat_threads；随项目落 .anfogame/gateway.db）
  src/tools         工具注册表（MCP stdio 与 HTTP 两面共用 SSOT）；schemas.ts = 参数契约零依赖导出面（exports "./schema"，壳侧 createTool 派生源）
  src/http          Hono 聚合面（工具 + chat 会话 + 只读审计 + /godot-ai/status）
  docs/protocol.md  上游 WS 协议规格（全部 file:line 引用）
templates/minimal-2d 最小 2D 模板（可运行 + 含测试）；templates/empty 极简空项目模板（无测试骨架）
vendor/godot-ai     vendored 上游（git submodule，tag v4.4.2 锁定；政策见 vendor/VENDORING.md）
scripts/            仓库辅助脚本（bootstrap.mjs 一键初始化：submodule + 依赖 + electron 二进制 + Godot 下载；活体冒烟 smoke-lib.mjs + mock/agent 两脚本；verify-embed.ps1 实机验收）
tools/              本地工具（gitignore，不入库）
  godot/            stock Godot 二进制（4.7.2-stable，直用未 vendored）
  demos/platformer  官方 godot-demo-projects 2d/platformer
docs/               三层结构：specs/（定稿事实与规格，含本文档）· planAndReports/（计划与可行性报告）· archived/（已完成报告）；索引见 docs/README.md
```

## 2. 壳骨架

- 构建：electron-vite 6（main/preload/renderer 三段），主进程/preload 输出 CJS，renderer Vite + Vue。
- **双页单 bundle**：renderer 按 URL query 区分 `page=launcher`（manager：项目发现/CRUD/启动）与
  `page=workspace&projectId=...`（项目壳：会话/对话/实机，窗口绑定项目不可切换）。launcher 动态
  import（不加载 assistant-ui/收编链重依赖）。窗口流转：启动 = launcher 窗；行内「启动」= 开
  workspace 窗（配套随窗启动），下拉「静默启动」= 只确保配套（**无窗原地拉起** gateway/editor，
  launcher 行内「地址行即状态」信息块消费；已有静默会话再点「启动」= 挂窗升级，配套不重启）；
  关 workspace 窗**按起源分叉**：窗起源 = 停该项目配套（现行不变式），静默起源 = 仅脱钩
  （配套继续后台跑，「打开窗口」常驻可随时再挂窗）；关窗两分支都广播 companion-status 作 launcher
  失效信号。**常驻托盘生命周期（2026-12-08）**：`window-all-closed` 不再退出，应用常驻系统托盘；
  托盘双击切换 launcher 显隐、右键菜单 =「打开 Launcher」+「退出」，悬停 tooltip「AnfoGame」。
  **launcher = 常驻单例**：点 X 拦截为 `hide()`（不销毁，toast 无），仅托盘「退出」/ before-quit
  真正退出（`markQuitting` 让位）；打开 workspace 窗 → 自动 `hideLauncher`，关闭最后一个 workspace
  窗 → 自动 `showLauncher`（由 `CompanionEvents.onWorkspaceOpened/Closed` 驱动）。启用单实例锁：
  已在运行时二次启动 → `second-instance` 唤出并聚焦 launcher，不新开进程/托盘。品牌 mark（手柄 +
  火花）的几何 SSOT = `scripts/gen-icon.mjs`，派生 `apps/shell/src/renderer/src/assets/logo.svg`
  （页脚 `LogoMark`）与 `apps/shell/resources/logo-{16,32,64,256}.png`（托盘/窗口图标）。
- 类型：`tsconfig.node.json`（main/preload/shared/tests，Node 类型）与 `tsconfig.web.json`（renderer，DOM 类型）隔离；`src/preload/index.d.ts` 声明 `window.shell` 全局类型。
- 安全默认：contextIsolation 开、nodeIntegration 关、sandbox 开、`zoomFactor: 1` 固定（收编坐标换算依赖 CSS px == DIP）。
- 响应信封：IPC invoke 一律返回 `{ c, data }`（c=0 正常）；业务错误主进程抛 `ServiceError`，由 `handle()` 包装层统一映射为 `{ c: <错误码>, data: null, message }`；非业务错误原样 rethrow。renderer 按 `ErrorCode` 结构化分流，不匹配 message 文案。workspace 级通道（chat/embed）按 sender 窗口路由到所属配套会话（`companion.byWindow`）。

## 3. IPC 契约（src/shared/ipc.ts）

manager 页通道（项目注册表在主进程，配套未启动也可用）：

| 通道 | 方向 | 语义 |
|---|---|---|
| `project:read-meta` | invoke | 读 `<项目>/.anfogame/project.json`（未登记返回 null；返回含解析后的 `mcpAuth` 生效配置值） |
| `project:create` | invoke | 三模式创建（template minimal-2d / empty / register 登记，判别载荷；创建链可达数分钟） |
| `project:update` | invoke | 更新元数据 `{path, name?, description?(null=清空), mcpAuth?}`（path 恒不可改；PATCH 语义，至少一项） |
| `project:precheck` | invoke | 登记预检 `{dir}`：valid/hasProjectGodot/hasPlugin/hasPortPatch |
| `app:launch-project` | invoke | 启动项目配套 `{path, mode: window\|silent}`：mode=window 额外确保 workspace 窗（重复启动已有窗 = 聚焦，已有静默会话 = 挂窗升级不重启）；mode=silent 只确保配套（不开窗，原地拉起 gateway/editor） |
| `app:stop-project` | invoke | 停止项目配套 `{path}`：gateway/headless 编辑器/试玩实例全套终止，窗开着则一并关闭；未运行抛 `E_APP_NOT_RUNNING` |
| `app:companion-list` | invoke | 全部运行中配套的运行信息 `CompanionRuntimeInfo[]`（状态 + 窗口开合 + 地址组 http/ws/mcp + token + 运行中实例的 MCP 鉴权模式 `mcpAuth`；launcher 运行信息块数据源，取代已删除的 `app:running-projects`） |
| `dialog:pick-directory` | invoke | 原生目录选择（openDirectory+createDirectory） |

workspace 页通道（按 sender 窗口路由到所属配套会话）：

| 通道 | 方向 | 语义 |
|---|---|---|
| `shell:embed` / `shell:release` | invoke | 实机收编本窗项目 / 解除并按 PID 终止 Godot |
| `shell:stage-rect` | send | 跟随 div 矩形上报流（streamId+seq 单调，latest-wins） |
| `shell:events` | send | `embedded`/`floating`/`godot-exit` 生命周期事件 |
| `chat:send` / `chat:abort` | invoke | 发送/中止 agent run；send 载荷 `{text, connectorId, modelId, images?}`——images 为图片附件数组（`{path 或 dataUrl, mediaType, name}` 判别；限额与白名单 SSOT = `CHAT_IMAGE_LIMITS`，见 §8.6）；abort 载荷 `{threadId}` 定向中止该会话在途 run（多会话并行，见 §8.2） |
| `chat:events` | send | ChatEvent 流（每事件恒带 threadId；按窗投递） |
| `chat:threads:list/new/archive/select/delete` | invoke | 会话 CRUD（恒绑定本窗项目；new 载荷 `{title?}`；改名无 IPC 面——标题落定单点在 main run 终态） |
| `chat:mcp-servers` / `chat:skills` | invoke | agent 扩展状态：MCP 有效面（合并配置 × 连接状态）与技能列表（§8.5） |
| `chat:mcp-config:get` / `chat:mcp-server:save` / `chat:mcp-server:delete` / `chat:agent-reload` | invoke | MCP 配置 CRUD（`{layer, name, entry}`）与 agent 重建入口（§8.5） |
| `app:companion-status` | send | 项目配套状态（gateway/editor starting|ready|error + detail；workspace 消费 error 横幅，launcher 作失效信号重拉 companion-list） |
| `app:companion-status-of` | invoke | 查询本窗配套当前状态（main 单源重播：workspace 刷新/重载后回填；非 workspace 窗返回 null） |

错误码（壳侧）：`E_GODOT_SPAWN_FAILED` / `E_GODOT_WINDOW_TIMEOUT` / `E_EMBED_FAILED` / `E_NOT_EMBEDDED` / `E_NO_COMPANION`（非 workspace 窗调用 workspace 级通道）/ `E_APP_NOT_RUNNING`（停止/挂窗未运行配套）/ `E_PLUGIN_PATCH_FAILED` / `E_TIMEOUT` / `E_GODOT_MISSING` 等——renderer 按 code 结构化分流，message 仅展示。（`E_WIN32_FAILED` 随 SetParent 样式手术方案移除。）

## 4. 窗口收编机制（M0 核心）

### 4.1 官方 `--wid` 机制（唯一收编路径）

收编走 Godot 官方参数 `--wid <hwnd>`（编辑器内嵌游戏 Editor Embed Game 的同款机制，4.4+）：
spawn 时传入 Electron 主窗口 HWND（十进制），**游戏进程知情配合**，自己把主窗口创建为壳窗口的 **owned 顶层窗口**（源码 `DisplayServerWindows::_create_window`：`owner_hwnd = p_parent_hwnd` 传入 `CreateWindowExW`，非 WS_CHILD）：

- 样式（`_get_window_style`，embed 分支）：`WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS`，无边框、无 `WS_EX_APPWINDOW`——任务栏与 Alt-Tab 无独立条目；
- **`owner`（GW_OWNER）= 壳窗口**：owned 窗口天然不进任务栏，跟随壳的最小化/销毁语义；
- Godot 创建窗口后**主动 `AttachThreadInput(..., FALSE)` 解除与父窗口的输入队列 attach**（源码注释：防止移动/缩放主窗口时的输入滞后），焦点与输入完全是独立顶层窗口语义，键鼠原生直达。

壳侧职责收缩为三件事，不做任何外部样式手术与 SetParent：

1. **等待**：EnumWindows 轮询（150ms 间隔，15s 上限）pid 匹配 + 可见 + `GW_OWNER == 壳 HWND` 的窗口（谓词 `isTargetWindow` 纯函数单测锁定）；超时抛 `E_GODOT_WINDOW_TIMEOUT`；
2. **放置**：owned 窗口的 `SetWindowPos` 用**屏幕物理坐标**，DIP→物理换算单点走 Electron `screen.dipToScreenRect(win, rect)`（把「壳内容区屏幕 DIP 原点 + 占位 div DIP 矩形」整体换算）；壳 `resize`/`move` 时重放（跨显示器 DPI 变化在此收敛）。**教训（1080p→4K 跨屏实测）**：手工 `dip × scaleFactor` 在 Windows 多显示器虚拟桌面 DIP 坐标系（以主显示器为锚、副屏 DIP 原点数值上等于其物理原点偏移）下会把副屏物理原点**乘两次**，游戏窗口系统性偏移约一个副屏原点距离——已移除全部手工乘法，勿再引入。
3. **复位**：Godot 进程任何原因退出（游戏内退出/崩溃）→ `exit` 事件 → 状态复位 + 事件通知 renderer。

renderer 侧跟随接口单点在 `stage/useStageFollow`（Vue 包装）→ `stage/stage-follow.ts`（框架无关采样器）：对目标 div 每动画帧采样 `getBoundingClientRect()`（CSS px == DIP），仅矩形变化（亚像素阈值合并）时上报——尺寸、位置、祖先布局、滚动、transform 动画一律被覆盖（不枚举变化源，ResizeObserver/scroll 事件方案有漏报面，弃用）。最小尺寸下限单点在主进程（`geometry.isStageRectUsable`），renderer 只如实上报。

### 4.2 为什么必须用官方机制（教训，继承自 M0 实测）

**外部进程强改样式 + `SetParent`（非知情收编）实测失败**：Godot 渲染器对收编毫不知情，表现为窗口黑屏（渲染循环在跑、音频继续，但主线程阻塞、`IsHungAppWindow` 恒真、任何渲染器都复现）。根因层：非知情 reparent 引发输入队列 attach 与渲染呈现路径断裂。这正是 PLAN 灵魂机制 1「直用优先，永不 fork」的佐证——官方怎么收编，我们就怎么收编。

### 4.3 失败预案（PLAN M0）

收编失败（窗口超时等）时 Godot 进程**不杀**，保持官方原生浮动窗口可玩，`EmbedResult.mode='floating'` + 原因码回传 renderer 展示。不回退帧流。

### 4.4 取舍与边界

- **进程管理（R6）**：只按 spawn 返回的显式 PID `child.kill()`（Windows 即 TerminateProcess；Godot 直启无子进程树）。主窗口 `closed` 时 `dispose()` 兜底，不留孤儿 Godot。
- **FFI 出口**：koffi 是唯一 Win32 FFI 出口（`src/main/win32/user32.ts`），业务代码不接触原生签名。koffi `register(fn, koffi.pointer(proto))` 注册 EnumWindows 回调（type 参数必须是回调指针类型）。
- **路径解析**：dev 下 `app.getAppPath()` = `apps/shell`，仓库根 = `../..`；`ANFOGAME_GODOT_EXE` / `ANFOGAME_DEMO_DIR` / `ANFOGAME_GODOT_ARGS` 可覆盖（`env || default`，空串视为未设置）。打包形态（asar）不支持，M0 明确 dev-only。
- **平台**：Win32 only（koffi 加载 user32 在模块加载期即 fail-fast）；窗口模型与 provider 均留抽象层。
- **已知观察（并已据此修正）**：`IsHungAppWindow` 对正常运行的 --wid Godot 窗口可能**恒报 true**（Godot 失焦时的消息等待模式所致），不作为健康判据；健康以「进程存活 + CPU 活跃 + 用户可见画面」为准。该判定曾作为窗口手术前置守卫（主线程 `applyRect` 快路径 + worker 跳过），实测导致「拖动壳窗口时游戏窗口跟随片刻后**永久停止**」（失焦即恒真、守卫全短路）——已从手术路径整体移除：主进程只查 `IsWindow`（`isAliveWindow`），worker 只查 `IsWindow`（句柄失效跳过），真挂起窗口由调度器超时重建兜底（§8.4）。

### 4.5 跟随链路与时序保证（单一接口）

跟随 = 「renderer 某 div ↔ 被收编窗口矩形」的全链单一接口，五段串联、每段单点：

1. **采样**（`renderer/src/stage/stage-follow.ts`）：帧对齐 **trailing 节流**——每 rAF 采样一次、变化才上报、同帧多次布局变化合并为当帧最新值、末值必达；静止零 IPC。**不用防抖**：连续拖动/布局动画期间防抖持续推迟上报直到静止，跟随断档。节流取舍的原因在此记录，不重复实现第二遍。
2. **传输**（`shell:stage-rect`）：`{streamId, seq, rect}`；`streamId` 为渲染进程页面生命周期常量（模块级），`seq` 全进程单调递增（模块级计数），emit → `ipcRenderer.send` 同步 FIFO。
3. **时序门**（`main/win32/stage-gate.ts`）：同一 streamId 只接受 seq 严格更大的消息，乱序/重放丢弃；流表有界（超限驱逐 seq 最小的旧流）。
4. **状态**（`EmbedController`）：持最近一次矩形；壳 `resize`/`move` 时按当前内容区原点重放（跨显示器 DPI 在此收敛），无渲染端参与。
5. **手术**（`RectScheduler` 单飞 mailbox → `rect-worker` FIFO）：见 §8.4。

时序保证的合同：**主端最终生效矩形 = 全局最新一次上报；中间态可被合并跳过（设计使然），永不回退（旧值不可能覆盖新值）**。各段单点：seq（源头单调）→ stage-gate（传输丢乱序）→ 单飞 mailbox（latest-wins 合并）→ 单 worker FIFO（执行序 = 派发序）。已知边界：worker 卡死重建时，孤儿线程中已进入内核的那一次旧手术无法撤回——首次成功 ack 后 `onRecovered` 重放当前矩形收敛（一次性、自愈）。

## 5. 验证

- 静态与单测一条命令：`pnpm verify`（= build + 全 workspace typecheck + test）。壳的纯函数（窗口过滤谓词、坐标换算）走 vitest；gateway 的协议纯函数（HMAC 转录、严格 JSON、握手帧守卫、capability、路径监禁、审计）走 bun test。
- 实机验收（M0 决策门）：壳内实机试玩、键盘鼠标原生直达、任务栏无独立窗。M0 实测结论：画面进壳 ✓、用户可操作 ✓、owned 窗口 + 无 APPWINDOW 程序化断言 ✓。
- `scripts/verify-embed.ps1`：Win32 结构断言与窗口级截图辅助（PrintWindow 对 GL/Vulkan 交换链窗口截不到内容，勿以其黑屏判断渲染故障）。
- gateway 与上游插件的 HMAC 证明已与 vendored Python 实现做跨运行时对照（同输入逐字节一致）；M1 端到端验收 = project_create → test_run 8/8 → editor_start 真实握手就绪 → get_editor_state/run_tests → /audit 可查 → editor_stop 按 PID 干净终止 → MCP stdio initialize/tools/list/tools/call → EOF 显式关停。（历史口径：`project_create` 工具已于 2026-12-02 收敛到壳专用 `/projects` HTTP 面，见 §7.3/§7.4）
- M2 端到端（全程经 MCP stdio，全程不经壳）：project_create → 项目 git init 模板基线 → 两轮迭代（editor_call：create_script/patch_script/write_file 落盘脚本与场景、ensure_action/bind_event 落输入、set_project_setting 落项目设置）→ 每轮 test_run 自证 → 项目内 git 提交；终验 = run_project liveness（helper_live）+ input_sequence 真实输入注入驱动位移 + game_eval 活体断言（场景状态读取 / 失败触发 GAME OVER / reset 复位）→ stop_project/editor_stop 干净收尾。test_run 23/23；审计 62 调用含失败历史；无孤儿进程。外部 agent 驱动辅助 = `scripts/mcp-drive.mjs`（JSONL 批调用，单项失败不中断）。（历史口径：现契约下外部 agent 的项目创建/登记移交壳 `/projects` 面；agent 在壳注册的项目上以 `editor_start/editor_call/test_run` 迭代，projectId 缺省 = 全局选中项目）
- M3 P0 冒烟（2026-12-01）：SDK bundle 进 CJS main ✓；renderer build + vue-tsc 免 React ✓；drift 契约测试 ✓；投影/折叠纯函数测试 ✓；P0-2 provider 层真实请求（`scripts/chat-smoke.ts`，bun headless 跑生产 ChatService）：MiniMax CN（openai-compatible）echo 工具调用 + 流式文本 + abort→aborted 全通过（付费收敛为两个短请求）；**mock 活体验证**（`scripts/chat-mock-smoke.mjs`，CDP 驱动真实 Electron renderer + `ANFOGAME_AUTO_EMBED=0`）：composer 真实路径发送、user 消息渲染、流式文本增长、echo 工具卡完成态、停止按钮 abort 收敛——7/7 通过。（2026-12-03 重跑全绿 10/10：脚本补 seed 后显式 reload + 清单备份还原 + 夹具 finally 清理，launcher 行只在挂载期读 localStorage，无 reload 断言结构上不可能通过；此前「通过」依赖历史残留行凑巧命中。）
- 测试不产生任何真实费用请求；Godot/demo 均为本地免费资源。

## 6. 环境变量

### 壳

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANFOGAME_GODOT_EXE` | `tools/godot/Godot_v4.7.2-stable_win64.exe` | stock Godot 二进制路径 |
| `ANFOGAME_DEMO_DIR` | `tools/demos/platformer` | demo 项目目录（须含 project.godot） |
| `ANFOGAME_GODOT_ARGS` | （空） | 附加命令行参数，空格分隔（如渲染器切换） |
| `ANFOGAME_LOG_LEVEL` | `info` | 主进程日志等级 debug/info/warn/error |
| `ANFOGAME_BUN` | （未设） | bun 可执行文件显式路径（gateway sidecar 用）；未设时按 PATH 扫描 → `~/.bun/bin` → fnm 全局定位，找不到 fail-fast `E_GATEWAY_BUN_MISSING` |

### gateway

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANFOGAME_GATEWAY_TOKEN` | （未设） | HTTP 面凭证；**未设 = 全部工具/审计路由 401 fail-closed**（承前代 F2） |
| `ANFOGAME_GATEWAY_MCP_AUTH` | `optional` | **MCP 协议面（`/mcp`）鉴权模式**：`required` = 必须带 Bearer（无/错凭证 401）；`optional` = 未带凭证放行（带头仍校验，错凭证仍 401），此类调用审计记 `unauthenticated=true`。其余 HTTP 面恒 fail-closed。壳启动时注入**解析后的最终值**（project.json 显式值 > env > 内置默认） |
| `ANFOGAME_GODOTAI_HTTP_PORT` | `8000` | gateway HTTP 面 = 插件发现端口（须与 EditorSetting `godot_ai/http_port` 一致） |
| `ANFOGAME_GODOTAI_WS_PORT` | `9500` | WS listener 端口（须与 EditorSetting `godot_ai/ws_port` 一致） |
| `ANFOGAME_GATEWAY_DB` | `<项目>/.anfogame/gateway.db` | 项目配套 SQLite（sessions/tool_calls/chat_threads；壳 launch 时注入） |
| `ANFOGAME_VENDOR_PLUGIN_DIR` | `vendor/godot-ai/plugin/addons/godot_ai` | 项目创建/登记注入的插件单一字节来源 |
| `ANFOGAME_TEMPLATES_DIR` | `templates` | 模板根目录（minimal-2d / empty） |
| `ANFOGAME_GODOT_EXE` | 同壳 | Godot 二进制 |
| `ANFOGAME_LOG_LEVEL` | `info` | gateway 日志等级（stderr JSON lines；stdout 是 MCP 协议通道，日志永不入内） |
| `ANFOGAME_ACTIVE_PROJECT_ID` / `ANFOGAME_ACTIVE_PROJECT_PATH` | （必填，壳注入） | **boot 绑定项目**：gateway 单项目实例的全部工具/会话归属；缺失启动即抛 E_BAD_REQUEST |
| `ANFOGAME_SAND3D_ENV_DIR` | `apps/gateway/sand3d` | sand3d uv 环境目录（pyproject/.venv/runner.py/vendored docs）；就绪检查 fail-fast `E_SAND3D_ENV_MISSING` |
| `ANFOGAME_SAND3D_TIMEOUT_MS` | `120000` | sand3d runner 执行超时（1_000-3_600_000；超时按显式 PID 树杀） |

多项目并行资源隔离（壳按实例注入）：HTTP/WS 端口对（`ANFOGAME_GODOTAI_HTTP_PORT/WS_PORT`，分配自 8100+/9500+ 空闲探测）、
DB 路径（项目内 `.anfogame/`）、编辑器端口 env（`GODOT_AI_HTTP_PORT/WS_PORT`，经插件注入补丁生效——见 §7.3）。
capability record 文件名 `http-<port>.json` 已按端口区分（`%LOCALAPPDATA%\godot-ai\capabilities\` 共享目录）。
外部 MCP 接入按项目 env（上表端口 + ACTIVE_PROJECT + GATEWAY_DB）。

### 壳 · chat

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANFOGAME_CHAT_MODE` | `agent` | `mock` = P0 冒烟专用合成事件流（显式选择才进入，绝不作配置缺失的静默兜底）；其余非法值启动即抛 |
| `ANFOGAME_USER_DIR` | （未设，= `os.homedir()`） | chat 全局面根（`~/.anfogame` 等价：connectors.json / 全局 mcp.json / skills）隔离杠杆；活体冒烟脚本注入临时目录防污染用户配置 |
| `ANFOGAME_CDP_PORT` | （未设） | 显式设置时开启 CDP 调试端口（活体验证/自动化），默认关闭 |
| `ANFOGAME_AUTO_EMBED` | `1` | `0` = 禁用启动时自动收编（自动化/无人值守模式） |

chat 连接配置存 `~/.anfogame/connectors.json`（跨项目共享；connector 携带 enabled 启用字段）；
chat 连接参数 = 发送载荷指定的 connector（输入区模型选择器 per-send 选择、发送时生效，
无全局激活语义）。
所选连接不存在/停用或无启用连接：不在壳启动期阻塞，`chat:send` 时抛 `E_CHAT_NO_CONNECTOR`
业务错误由 renderer 结构化展示（引导重选或打开 设置 → 连接）。

## 7. gateway（M1）

### 7.1 拓扑：gateway 接管 Python server 角色（R2 去化 Python 化落地）

上游 v4 拓扑是 **插件 = WS 客户端，server = listener**（`connection.gd:346-352` 硬编码拨出）。gateway 按上游协议原样接管 listener 角色，不重写任何 op：ops 真正执行体仍是 vendored GDScript 插件。完整协议规格（含全部 file:line 证据）见 [apps/gateway/docs/protocol.md](../../apps/gateway/docs/protocol.md)，要点：

1. **capability 发布**：gateway 自生成 `{version:1, http, websocket, instance_nonce}`（http=URL-safe 令牌、websocket=64 位小写 hex、两者必异），写 `%LOCALAPPDATA%\godot-ai\capabilities\http-<http_port>.json`（≤1024B、恰四键、无反斜杠——插件侧校验极严，Windows 下目录固定不可 env 覆盖）。写盘为 temp 文件 + 同目录 rename 原子替换（承上游），插件读不到半截 record；上游的 PortClaim 锁与连接预算等纵深件 gateway 暂未实现（loopback + HMAC bearer 主鉴权仍在）。
2. **发现**：插件生命周期读 record → 带 `Authorization: Bearer <http>` 探活 `GET /godot-ai/status`（响应 `ws_port` + `instance_id==instance_nonce`，≤8KiB；字段为上游投影的必需子集，插件对其余字段全部容忍）→ 版本/端口匹配才拨 WS。bearer 比较用常数时间比较（与 gateway token 同标准）。
3. **四步握手**（5s 超时，键集精确 6/12/3）：`auth_hello → auth_challenge → auth_response → handshake_ack`。HMAC-SHA256，key=64 hex 字符串的 **ASCII 字节**（非解码 32 字节），转录=域串+每值 `\n<UTF-8字节数>:<值>`（int 十进制；project_path 按原串不规范化）；server proof 域 `godot-ai-ws-v2/server-proof`，client proof 域 `godot-ai-ws-v2/client-proof`（11 值定序，gateway 重算校验，proof-first 校验后才暴露版本门）。入站校验 fail-closed：session_id 按上游 1-128 + 字符集（长项目目录名的 slug 不被误拒）、`editor_pid≥0`、`server_launch_mode` 字符集；close code 对齐上游分流——1008 帧形状/字段域/JSON 非法、4002 协议版本或帧阶段不符或 Godot<4.7、4003 nonce/proof 失败、4001 重复 session_id；帧上限按 UTF-8 字节计（预认证 8KiB / 认证后 4MiB，超限即断）。版本门=字符串精确相等（gateway `server_version` 恒 `4.4.2` = vendored 插件版本）；mismatch 时 gateway **不断开**（照上游 server 角色），由插件 lifecycle 转 BLOCKED 并给「Choose Replace」可操作出路——主动断开会引发重连循环 + 误导性 ws_auth_failed 诊断。WS 拨入前置回环 origin guard（Host/Origin/Sec-Fetch-Site，承上游 origin_guard.py 回环子集）：loopback ≠ 认证，DNS rebinding 与浏览器探活请求在升级前 403。
4. **命令信封**：`{request_id, command, params?}` → `{request_id, status, data, error?, readiness, error_watermark?}`；deferred 命令的 `_deferred` 哨兵由插件 dispatcher 内部消费、**从不上线**，最终帧经 `send_deferred_response` 携带同一 request_id 结算 pending（响应腿超时作废）——gateway 不设哨兵分支，只维持 pending 表（protocol.md §2.6）。`editor_call` 内置命令超时表兜上游 deferred 预算（dispatcher.gd:35-51 等的手工投影，上游改表需同步），可用 `timeoutMs` 覆盖，表外命令回落 10s。出站参数前置拒绝非有限数（JS stringify 会静默变 null）；入站严格 JSON（手写解析器拒重复键——Bun reviver this 绑定不可靠）。
5. **就绪判定** = handshake_ack 发送成功且会话 publish；supervisor 再轮询 `get_editor_state` 至 `readiness=ready` 才返回（轮询超时与握手超时同样收敛为停进程 + 抛错，不留半开状态）。

### 7.2 headless 看护

- 启动命令：`GODOT_AI_ALLOW_HEADLESS=1 godot --headless --editor --path <project>`（上游唯一 opt-in；版本门 4.7+ 在插件内）。
- fail-fast：进程意外退出 → 丢弃会话 + 有界重启（5 分钟窗内 3 次，超预算即 E_EDITOR_DOWN 停机）；任何 godot-ai 调用在无就绪会话时抛 `E_EDITOR_DOWN`，不静默降级（R3）。spawn 失败（无 pid / ENOENT）只发 `error` 不发 `exit`，按死亡路径处理，避免 `running` 幽灵态。
- 换项目先停旧实例并等待退出（≤3s）再 spawn，避免新旧编辑器争写 `.godot` 导入缓存；`editor_start` 单飞（并发调用显式拒绝，registry 不串行化调用）。
- 一切终止以 spawn 记录的显式 PID 为起点（R6，不按镜像名扫杀）；Windows 用 `taskkill /PID <pid> /T /F` 连带终止其子进程树——编辑器经 `run_project` 派生的游戏/测试进程不留孤儿。

### 7.3 聚合工具面（唯一入口 + 审计；boot 绑定单项目）

- gateway 是**项目配套**：boot env（`ANFOGAME_ACTIVE_PROJECT_ID/PATH`，壳 launch 注入，必填 fail-fast）绑定单项目，全部工具作用于它，无 projectId 入参、无项目实体管理面（manager 页 IPC 直连壳主进程注册表）。工具 SSOT：`test_run / editor_start / editor_stop / editor_status / editor_call / editor_docs / sand3d_run / sand3d_docs`（sand3d 组 = 3D 资产生成与 vendored 文档按需读，机制见 [sand3d.md](sand3d.md)）。**三面同源 = `src/mcp-server.ts` 工厂**：MCP stdio（外部 agent，按项目 env 接入，连接级 session）、`POST /mcp` streamable-HTTP（外部客户端直连 URL；Bearer token 可选——鉴权模式见 F2 段；**stateless** 每请求独立实例、sessionId 无归属、enableJsonResponse 单 JSON 响应、GET/DELETE 405；协议测试 = `tests/mcp-http.test.ts` 真 SDK Client 内存直连）与 HTTP 工具面（壳内 chat agent 的工具通道，`GET /tools` 同步暴露目录）共用同一 registry 与信封投影。**各入口都监听插件发现端口**（`http/server.ts` serveGatewayHttp 共享）：capability record 指向 http_port，MCP 模式不开 HTTP 面会让插件探活 401、误判端口被占而永不拨 WS（M2 实测教训）。
- **多项目并行 = 多 gateway 实例**：端口对由壳按实例分配（空闲探测 8100+/9500+），DB 随项目（`.anfogame/gateway.db`）。插件端口唯一来源是用户级全局 EditorSettings（探查证实无原生覆盖通道）→ **插件注入时补丁**：`client_configurator.gd` 的 `http_port()/ws_port()` 读取链头部插入 env 分支（`GODOT_AI_HTTP_PORT/WS_PORT` 合法值优先），submodule 保持原样（PLAN R2 vendored patch 兜底）；锚点漂移 = `E_PLUGIN_PATCH_FAILED` fail-fast（壳侧测试含真实 vendored 锚点守卫）。gateway spawn 编辑器时注入同值 env，capability record 文件名按端口区分（`http-<port>.json`）→ 实例间不串话。
- `editor_call` 是 godot-ai op 的通用翻译口（snake_case 命令名，契约 SSOT = 上游 `vendor/godot-ai/docs/TOOLS.md` 与插件命令注册表，不复制清单）。headless 下截图类产空图（渲染分离 R4，看/玩走 M0 窗口收编实机通道）。上游对 project.godot 等受保护文件拒直写：项目设置走 `set_project_setting`，输入 action 走 `ensure_action`/`bind_event`。
- `editor_docs` 原位按需读上游文档（submodule 内 `vendor/godot-ai/docs/`，零复制零 MANIFEST，与 vendored 插件同源同版本）：`topic` 固定枚举（tools 全命令清单+用法 / tool-surface 命令名映射 / testing / animation-recipes / shader / visual-shader / index 静态清单），无路径参数零穿越面；读取管线与 sand3d_docs 共用单点 `src/tools/vendored-doc.ts`（jail 复核 + 缺失 fail-fast `E_EDITOR_DOCS_MISSING` + 128KB 截断）。篇目枚举是 curated 投影，升级 submodule 时核对上游篇目增删。
- 错误信封的 message 并带 details（GatewayError.details JSON 序列化随行）：外部驾驶者只看得到 code+message，超长由 registry RESULT_CAP 截断兜底。协议矩阵见 [gateway-shell-protocol.md](gateway-shell-protocol.md)；HTTP 面 SSOT = openapi.yml（contract:gen 管线）。
- 审计=只记录不拦截：每次工具调用（含失败）记 `tool_calls`；`GET /audit` 按 tool/session/project/ok 过滤。session 记账：MCP 连接=一个 session（成功工具调用回填 boot 项目 id）；HTTP 经 `x-anfogame-session` 头归属。
- 鉴权 fail-closed（F2）：无 `ANFOGAME_GATEWAY_TOKEN` = 工具与审计全 401；`/godot-ai/status` 用独立 capability bearer；`/health` 免鉴权。**唯一例外 = MCP 协议面 `/mcp`**：其鉴权模式由 `ANFOGAME_GATEWAY_MCP_AUTH` 决定（`required|optional`，缺省 optional = 免鉴权）——`optional` 时未带 Authorization 头的请求放行（带头一律校验，错凭证/畸形头仍 401），此类工具调用审计记 `unauthenticated=true`（`tool_calls.unauthenticated` 列，既有 per-project DB 启动时幂等补列）；`required` 时恒 fail-closed。

### 7.4 项目即目录：注册表与模板（壳主进程单点）

- **项目即目录**：元数据事实源 = `<项目>/.anfogame/project.json`（`{id: uuid, name, description, path, createdAt, mcpAuth?}`，登记/创建时由壳主进程写入，新建/登记默认写入 `mcpAuth: optional`；`mcpAuth` = MCP 面鉴权模式显式值，缺省 = 未显式设置，见 §8.2 MCP 鉴权开关；IPC DTO 另补解析后的生效值 `mcpAuth` 与显式标记 `mcpAuthExplicit`（磁盘未写 = false））；配套数据（gateway.db）同目录；**无中心注册表**——manager 页清单 = localStorage 路径列表（发现过程，`anfogame.project-paths`），元数据逐行 IPC 读盘，失同步以磁盘为准。「移除出列表」即归档（目录与数据不动，重新添加即找回）；真删目录不做 UI。
- **注册表服务（shell `main/projects/registry.ts`）**：三模式创建（template minimal-2d / empty / register）+ 登记 + 预检（valid/hasProjectGodot/hasPlugin/hasPortPatch）+ 更新（name/description/mcpAuth，**path 恒不可改**，description null=清空）+ 插件安装。模板链直接 spawn godot（复制 → 注入插件+端口补丁 → headless import →（minimal-2d 含）boot 冒烟 → 写 project.json；失败留现场不静默清理、不入册）。目录监禁（R7）：绝对路径禁入仓库受保护区；已存在非空 `E_PROJECT_EXISTS`；父目录缺失 `E_PATH_ESCAPED`。模板创建不改写 project.godot 的 `config/name`（project.json name 为展示 SSOT）。
- **register 边界**：校验 project.godot；`injectPlugin`（=「安装/修复配套」确认）→ 复制缺件 + 端口补丁 +（复制时）import；已含插件但缺补丁 → 仅补写补丁文件（多项目并行前提，manager 页对话框承担确认）；无插件且不注入 → 零侵入登记（editor_* 不可用，试玩/测试不受影响，不支持多并行）。
- chat 会话恒绑定 boot 项目（`chat_threads.project_id` = boot id）；`GET /chat-threads` 默认过滤已归档；`PATCH` 支持 title / archived（软删标记，无解除归档面）。thread/session 行解耦：删除不动 session 行（记账历史不丢）。
- 创建三模式（判别载荷，manager 页对话框）：`template`（minimal-2d：复制 → 注入 vendored 插件+端口补丁 → `--headless --import` → `--quit-after 120` boot 冒烟 → 全过才写 project.json，失败留现场不静默清理）；`empty`（templates/empty 极简模板：复制 → 注入 → import，**跳过冒烟与测试骨架**，`smokeMs:null`）；`register`（登记已有 Godot 项目目录：校验 project.godot，零复制零注入为默认，`injectPlugin` 确认后安装配套 = addon 复制 + project.godot enabled 行合并改写 + 端口补丁 + import）。`dir` 必填绝对路径；路径监禁（R7）：绝对路径禁入仓库受保护区；目录已存在且非空拒绝（E_PROJECT_EXISTS）。模板创建不改写 project.godot 的 `config/name`。
- chat 会话恒绑定 boot 项目（`chat_threads.project_id` = boot id）；`GET /chat-threads` 默认过滤已归档；`PATCH` 支持 title / archived 归档。
- 模板约定（tests/README 同步）：`res://tests/test_runner.gd`（SceneTree 入口）+ `test_suite.gd`（断言套件）；结束行 `TESTS: <p> passed, <f> failed` + 退出码 0/1——`test_run` 判定 = 退出码 0 + TESTS 摘要 + `failed=0` + **`passed>0`**（无有效测试不给假绿）。`testScript` 强制 `res://` 项目内路径（映射 fs 后过 jail，防项目外任意 GDScript 执行）。子进程输出并发读取、各自有界保留尾部 64KB（超限丢头部，摘要恰在尾部；不做全量累计）。**empty 模板不含测试骨架**：对其 test_run 前需先由 agent 产出测试骨架。
- **两条测试通道语义分明**：gateway `test_run`（自 spawn headless，模板约定，不依赖编辑器存活）与上游 `run_tests`（编辑器进程内，找 `McpTestSuite` 子类，带 300s budget 与缓存警告）。模板走前者；生成项目如采用 McpTestSuite 约定则两条皆可用。

## 8. 壳内 chat（M3，P0 骨架已落地）

选型与取舍见 [clineSDK.md](clineSDK.md) 与 [assistant-ui/vue.md](assistant-ui/vue.md)；此处只记已落地的机制。

### 8.1 架构与数据流

```
main（每 workspace 一套）：ChatService（chat/chat-service.ts，mode: mock | agent）
  agent   = Cline SDK Agent（@cline/agents 轻量 AgentRuntime，每 send 重建）；连接参数 = 发送载荷
            指定的 connector（providers.ts 目录解析 providerId/默认端点/请求体扩展，connector 覆盖
            baseUrl/modelId；Llms.createGateway providerConfig 注入 scoped fetch，目录驱动的厂商
            请求体扩展如 MiniMax reasoning_split=true 分离思考内容）
  mock    = 显式 ANFOGAME_CHAT_MODE=mock 的合成 ChatEvent 流（P0 冒烟专用）
  ↓ SDK 事件经 projectAgentEvent（chat/events.ts 纯函数）投影（threadId 由 emit 单点附加）
shared/ipc.ts：chat:send / chat:abort / chat:threads:*（invoke，按 sender 窗路由）+ chat:events（send，按窗投递）
  + ChatEvent（每事件恒带 threadId）/ChatMessage 契约（三端 SSOT）
  ↓
renderer（workspace 页，窗口绑定项目）：useWorkspace 单源（会话/选中/运行指示）
  useStageChat 订阅 chat:events（本窗投递）按 threadId 分流 → applyChatEvent（chat/projection.ts 纯函数）折叠 → ChatMessage[]
  → createChatRuntime（chat/runtime.ts 隔离层）组 ExternalStoreAdapter → ExternalStoreRuntimeCore
  → AssistantRuntimeImpl → RuntimeAdapter → AuiConfig → StageMessages/StagePromptInput primitives 渲染
```

manager 页（launcher）不经上述链路：项目清单（localStorage + project.json）→ `app:launch-project` →
main 开 workspace 窗并启动配套（gateway spawn + editor_start 常驻）。

### 8.2 机制与取舍

- **契约 SSOT 管线（M3 定稿）**：HTTP 面协议 SSOT = `apps/gateway/openapi.yml` → `openapi-typescript` 生成 `src/http/generated/schema.d.ts`（exports `@anfogame/gateway/http-schema`）——壳 GatewayClient 在 openapi-fetch 上组装（路径/方法/头/DTO 全生成类型，路径拼错与工具名越界编译期报错），gateway handler 响应用生成类型；工具参数 schema 的运行时校验 SSOT 仍是 `src/tools/schemas.ts`（exports `./schema`），壳侧 `buildGatewayTools`（chat/gateway-tools.ts）从它派生 createTool 定义。两侧 AssertEqual 锁：spec 工具枚举 ↔ TOOL_NAMES、spec ProjectInfo 等 ↔ IPC 契约、信封错误臂键集。WS 面 SSOT = `apps/gateway/asyncapi.yml` → `@asyncapi/parser` 校验 + `json-schema-to-typescript` 生成 `src/godotai/generated/ws-messages.d.ts`，与 handshake.ts 校验类型 AssertEqual（ws-contract-lock.ts）。drift 拦截 = `pnpm contract:check`（重生成 diff，verify 一并执行）；协议描述与保证矩阵见 [gateway-shell-protocol.md](gateway-shell-protocol.md)。drift 由壳侧契约测试锁定（schema 逐键比较；SDK 固定剥离 `$schema` 元数据键，其余含 `additionalProperties:false` 原样保留）；端到端 wire 一致性由 gateway/tests/gateway-client-compat.test.ts（真 buildApp + 壳 client 内存直连）锁定。工具 description 同样从 schemas.ts 的 `TOOL_DESCRIPTIONS` 派生。
- **SDK 类型入口**：`AgentRuntimeEvent` / `AgentMessage` 从 `@cline/agents`（SDK 的实际类型源）导入，`@cline/sdk` 主入口不 re-export 这两个类型。
- **模型连接（connector，2026-12-02 落地；同日修正为 per-send 选择 + 模型复数集）**：连接+模型参数 = 发送载荷指定（`chat:send` 载荷 `{text, connectorId, modelId}`），env API key 路径退役、无全局激活语义。provider 白名单目录（`main/chat/providers.ts`，后端定义：minimax-cn / deepseek / glm / custom，统一 openai-compatible 直连面、baseUrl 显式声明）经 IPC 投影前端；connector = 连接实例（name/providerId/**customModels 模型增量**/apiKey/baseUrl 覆盖/**enabled**），CRUD 存 `~/.anfogame/connectors.json`（跨项目共享、原子写回）。**模型是复数的**：可用模型有效集 = provider 目录清单 ∪ connector 额外添加（customModels 增量落盘，目录清单 = 模型 SSOT——目录升级自动带入新模型）；存量单值 modelId 文件装载时迁移（目录内并入、目录外进增量）。apiKey 加密载体自描述（`{enc:'safeStorage'|'plain'}`）：生产 = Electron safeStorage（`apikey-cipher.ts` 组合根注入，不可用即 `E_CONNECTOR_CRYPTO` fail-fast 不降级），bun 脚本/单测 = plain 直通（形态不匹配解密即抛）；密文形态非法/解密失败/目录外 provider 条目隔离跳过。**发送装配**：`pickSendConnector` 按载荷 (id, modelId) 解析（连接不存在/停用/模型不在清单 → `E_CHAT_NO_CONNECTOR` fail-fast 不回落），Agent 每 send 重建（构造廉价、MCP 控制器独立复用、快照 restore 播种零损失——连接变更即时生效，CRUD 无需重建）；无启用连接同码拒绝。「测试连接」= `GET {baseUrl}/models` 探测鉴权（零 token 成本、redirect 禁跟随、10s 超时、显式点击触发）。**选择器 UI**：输入区发送旁 shadcn-vue Select，optgroup 按连接（名称（厂商））、选项 = 该连接各模型；停用连接不出现；选中值 localStorage 记忆（`anfogame.chat-connector`，origin 级 `连接id::模型` 复合），残值失效回落第一个启用连接（仅默认值回落）；运行中切换不影响在途 run。数据单源 = `useConnectors` 模块单例（选择器与设置面板共享）。UI = 统一 SettingDialog（shadcn-vue Dialog + Tabs，左侧竖排 tabs：连接/MCP/技能；三面板独立装载互不共享状态，侧栏入口「设置」）。
- **shadcn-vue 组件层（2026-12-02 引入；2026-12-03 存量页面全量重构）**：壳 renderer 全量 shadcn-vue：`reka-ui` + `clsx`（`tailwind-merge`/`class-variance-authority` 已有）+ `components.json`（CLI 配置）+ `lib/utils.ts` `cn()` + `components/ui/`（button/input/label/checkbox/switch/select/dialog/tabs/badge/tooltip/alert/skeleton——reka-ui 基座官方形态；CLI add 在本仓 electron-vite 多 tsconfig 结构下 resolvedPaths 校验失败不可用，新增组件按官方源手写同形态落位）。shadcn-vue `reka-nova` 令牌（中性灰阶 OKLCH / 圆角族 / Inter 无衬线 / 紧凑密度）由组件继承，紧凑密度由调用方 class 覆盖（px-2/text-[11px] 等）。存量重构已完成（launcher/侧栏/Confirm+EditOrCreate 两对话框/舞台消息折叠件/设置面板/GamePreview 顺迁；**文件管理器面板 2026-12-06 废止并物理删除**），renderer 无手写 HTML 控件；`data-testid` 契约（CDP 冒烟依赖）与 anfo Scroll 滚动体系（AutoScrollView viewport 协议）原样保留。机制取舍：**对话框基座 = ui/dialog**（reka 承担焦点陷阱/滚动锁/Escape/遮罩；vite-dialogs-plugin 挂载形态 open 恒 true，update:open(false) → reject('dismiss') 映射，submitting 期在 onOpenChange 拦截关闭；DialogContent `hide-close` prop 隐藏右上角 X 钮——插件对话框交互面保持「取消/确认/Escape/遮罩」）；**按钮 title 提示退役为 Tooltip**（ui/tooltip 生成件**不自带 Provider**——reka `TooltipRoot` 强制注入 `TooltipProviderContext`，缺失即 setup 抛错，故每个应用入口必须包一层 `TooltipProvider`，见 §9 对话框条；disabled 按钮 pointer-events-none 使 hover 不可达，外层包 span 作触发器补救）；**错误横幅一律 Alert destructive**（紧凑密度 class 覆盖）；**装载骨架 = Skeleton**（launcher 列表；文件树骨架随文件管理器面板废止删除）；**受控输入 = anfo/Input**（按 ui 层禁改规则以 `anfo/Input.vue` 组合 ui/Input：`defineModel` + 把模型以 **modelValue prop** 传给 ui/Input，由其官方 `useVModel(passive)` 完成桥接；基类样式复用 ui/Input 单点，其余 attrs 链式透传。**踩坑记录**：曾把模型挂在原生 `:value` attr 上——ui/Input 内部 vModelText 的 mounted 会用指令参数（建模值 undefined）回写 `el.value`，覆盖 attr 写入的初值：初始非空值不回填、输入后可写回；2026-12-08 暴露为编辑项目对话框名称/描述不回填，初值必须经 modelValue prop 进入。IME 保护由 ui/Input 内部原生 v-model（vModelText 的 isComposing 守卫）承担，anfo 层不再自行拦截；输入框 import 恒走 `@/components/anfo`，ui/input 原样保留）；chat 消息流视觉语言（气泡/正文/字号）保持不动。
- **思考内容分离（reasoning_split 注入）**：MiniMax 扩展参数 `reasoning_split` 缺省（false）时思考以 `<think>` 标签内嵌 content 文本流返回，SDK/AI SDK 均不解析该标签（思考污染正文）；`true` 时思考走独立 `reasoning_content` 字段，AI SDK openai-compatible 原生读取转 reasoning 流，投影/渲染链路零改动。SDK 配置面无请求体扩展口（`@ai-sdk/openai-compatible` 参数白名单固定、gateway options 仅协议特定项），故以 provider 目录的 `requestBody` 声明 + `createProviderFetch` scoped fetch 注入请求体——仅拦截发往该 provider 端点的 JSON POST，其余请求原样透传。Agent 高级形态（`new Agent({ model })`）与友好配置（providerId/modelId）内部路径完全一致（`createGateway(providerConfigs).createAgentModel`），行为零漂移。多轮思维链连续性不受影响：快照保留完整消息，assistant 消息序列化时回写 `reasoning_content`。
- **zod 版本对齐**：createTool 的 zod 重载绑定 SDK 内部 zod@3 类型，壳用 JSON Schema 重载（`z.toJSONSchema`，壳与 gateway 同为 zod@4 同一实例）；运行时校验仍由 gateway zod `.strict()` 面承担。
- **SDK bundle**：`@cline/sdk` 与 `@cline/agents`（后者在壳 dependencies 且 ESM-only 无 main 导出）都必须 bundle 进 CJS main——`externalizeDepsPlugin({ exclude: ['@cline/sdk', '@cline/agents'] })`；只排 sdk 时 agents 被 externalize，运行时 `ERR_PACKAGE_PATH_NOT_EXPORTED`（活体首跑实测）。optional peer `posthog-node` 以 fail-fast stub alias 顶替（遥测显式关闭，stub 被构造即抛错）。
- **CDP 活体验证通道**：`ANFOGAME_CDP_PORT` 显式设置时 main 以 `app.commandLine.appendSwitch('remote-debugging-port', …)` 开启（45 实测命令行 `--remote-debugging-port` 开关不生效，必须 appendSwitch）；默认关闭，产品行为不变。活体冒烟脚本 = `scripts/chat-mock-smoke.mjs`（CDP 驱动真实 renderer：composer 输入 → 流式断言 → 工具卡 → abort 收敛，7 项断言，生命周期自治按 PID 树杀）。
- **自动化解耦开关**：`ANFOGAME_AUTO_EMBED=0` 时 embed invoke 抛 `E_EMBED_DISABLED`（跳过 Godot 自动收编）。历史「mock 事件流与自动收编并发时主进程挂死」已定位并根治（§8.3 挂死根治），chat 验证可带收编运行。
- **免 React**：renderer 段 `react` alias 到 `@assistant-ui/tap/standalone-shim`（含 compiler-runtime），alias 仅进 renderer 段；产物实测无官方 react 包痕迹。
- **投影覆盖面**：`run-started` / `assistant-reasoning-delta`（→reasoning-delta，思考流）/ `assistant-text-delta` / `tool-call-delta`（→tool-call-preparing，模型流式生成工具入参的瞬态信号——无负载纯信号，main emit 单点做 false→true 边沿抑制防 delta 高频 IPC 风暴；状态机置 `ChatProjection.toolPreparing` 瞬态字段，不进 messages、快照装载无残留，tool-started/run 起止清零；renderer 在消息流末尾渲染「正在准备工具参数…」spinner 行，消除长参数期间的舞台视觉静默）/ `tool-started` / `tool-finished` / `run-finished` / `run-failed`；其余 SDK 事件显式忽略（投影为 null 不发送）。`tool-finished` 缺 result part 视为 SDK 协议违约抛错。每个 IPC 事件恒带 `threadId`（emit 单点附加）——renderer 按其分流：舞台只折叠当前会话事件，侧栏运行指示消费 run-started/run-finished。
- **终态单源**：`run-finished` / `run-failed` 事件不投影（0.2.2 实测 SDK 在 run 结束时既发事件又 resolve promise，双投影会造成终态双发）；ChatService 的 IPC 终态唯一来源 = `agent.run()` 返回值（`mapRunStatus` 映射，未知终态 fail-fast 抛错）与异常路径。
- **abort 初始化窗口补刀**：SDK `abort()` 在其 `abortController` 创建前是静默 no-op（`execute` 异步初始化窗口，`send` 后立即 `abort` 会完整跑完 run——P0 实测）。事件流首个事件必在 controller 创建后发出，subscribe 回调对 `abortRequested` 幂等补刀保证早期 abort 落地。
- **折叠状态机违约面**：run 外事件（含 reasoning-delta / tool-call-preparing）、并发 run-started、重复 toolCallId、tool-result 先于 tool-call、无 run 时 run-finished——一律抛错由订阅方结构化展示，不静默吞。用户消息不经事件流（main 不回显），发送路径直接 append。thinking（M3 reasoning）段：尾随 reasoning part 累积、text 交错时分段（与快照投影同一语义）；渲染 = MessageReasoning（默认折叠 → 流式展开灰字 → 结束自动折叠「思考」，可手动展开）。**状态机单源共享**：折叠状态机实现在 `shared/chat-projection.ts`（零依赖纯函数），main 与 renderer 同一实现——main 以其维护在途 run 的活投影（见 run 生命周期），杜绝同一折叠语义双份手写漂移。
- **run 生命周期（thread 级单飞 · 多会话并行，2026-12-03 定稿）**：单飞单位 = 会话——同会话运行中再 send 拒绝（`E_CHAT_RUNNING`，message 带会话标题），两会话可同时 run（`runState: Map<threadId, RunState>`：事件归属/活投影/中止标志/Agent 引用全 per-run 且经闭包捕获，互不串台）；一切 run 有终态（completed/aborted/error），abort 路径以 per-run `abortRequested` 标志区分中止与真错误；`chat:abort` 按 threadId 定向（renderer 只停当前选中会话，无全局停止）；mock 合成流 abort 同步发终态 + `resolveRun` 收敛 send promise（无永久 running——旧实现 mock abort 停定时器后 send promise 悬挂、服务此后恒报 E_CHAT_RUNNING 的隐性 bug 一并根治）；mock 定时器 per-run，send finally 与 dispose 双兜底清理。**run 进行中允许切换/刷新/新建会话**：事件 threadId 与工具 session 归属锚定在途 run（活投影 `live`——共享状态机由 emit 单点同步累积，用户消息手动 append、run-started 及后续事件经事件折叠），切换只改视图、在途 run 继续跑；装载在途会话（`selectThread` `running=true`）返回「快照投影 + 活投影消息」，renderer `resumeLiveRun` 重对齐续流游标（切换 watch 先同步预建 run 容器消除 loadHistory await 窗口的事件违约）——**窗口刷新不再丢在途内容/报 `run 之外` 违约**；`chat:threads:list` 透出 `runningThreadIds: string[]`（renderer 刷新后恢复侧栏运行指示单源，多指示集合）；run 结束后 run-finished → loadHistory 快照回填完整历史。活投影违约（理论不可达）时 main 停用 live 留痕、IPC 事件照发（renderer 同一违约语义结构化报错，不双静默）。mock 模式不维护活投影（刷新恢复不回放前半段，running 归属照常透出），内存假会话同样多会话（`mockThreads` Map，与 agent 模式同机制无双路径）。**E_CHAT_RUNNING 剩余面（本次收缩后仅两处语义）**：① 同会话运行中重复 send；② 归档/删除运行中会话（`assertThreadIdle` 目标会话级，renderer 前置禁用 + main fail-fast）——设置类操作（连接 CRUD / MCP save·delete / agent-reload）与新建/切换会话运行中全部放行。**已知边界（v1 接受）**：同项目并行会话共享 Godot 编辑器实例与项目文件系统（底层请求被编辑器进程顺序处理，操作序列可能交错，由用户调度）。**draft 转正 ≠ 会话切换（2026-12-03 竞态根治）**：首条消息发送时 draft（`draft-*` id）被 gateway thread id 替换——useStageChat 的选中 watch 以单次转正标记短路重置分支，投影保持连续；否则装载 IPC 与在途 run 事件竞态，会把 run 容器从 messages 清掉（下个事件即 `E_CHAT_EVENT_INVALID`「当前 assistant 消息丢失」；mock 的 run-started 在 chatSend 处理器内同步发出，竞态必输；agent 模式下表现为用户消息被静默抹掉的隐性竞态）。
- **run 失败可见性（2026-12-03）**：run error 终态三层可见——① 实时面：`run-finished(error)` 进投影状态机 `lastError`，舞台顶部红色横幅（`stage-run-error`）展示，run-started 自动清空；② 持久面：SDK 快照 `lastError`（实证语义：失败 run = `status:'failed'` + 非空 string；成功 run 键不存在；中止 = `aborted` 不当错误展示）经 `snapshotLastError` 提取进 `chat:threads:select` 载荷 `lastError` 字段，renderer 装载时恢复横幅——**切走再切回/窗口刷新后失败原因不消失**（供应商配额打满这类「run 秒结束无输出」的失败不再静默）；在途 run 装载时跳过恢复（陈旧错误不盖在跑着的 run 上）。③ 发送期业务错误（未进 run）走既有 `stage-send-error` 内联横幅，两横幅互不混用。
- **editor_start 幂等**（boot 绑定后）：同项目已在运行 → 直接返回当前状态，不杀不重启（否则 agent 每轮调用 editor_start 都会重启编辑器，readiness 反复 importing/ready 刷屏）。
- **chat 配置惰性校验**：agent 模式发送时所选连接不存在/停用（或无启用连接）→ `chat:send` 抛 `E_CHAT_NO_CONNECTOR`（业务错误，message 引导重选或 设置 → 连接），不在壳启动期阻塞窗口收编等非 chat 功能。发送期业务错误（未进 run）由 useStageChat 的 `sendError` 内联结构化展示，不进投影状态机（事件流违约守卫保持纯净）；无启用连接时输入区发送按钮前置禁用（UI 防呆 + main fail-fast 双保险）。
- **渲染工具卡**：MessageToolCall.vue（`#tool-call` slot，`useAuiState(s => s.part)` 取状态面）= tool-fallback 等价物；渲染 名称/运行态/参数(argsText)/结果(截断 JSON，isError 红显) 。MessagePrimitiveParts 具名 slot（text/reasoning/tool-call）逐 part 渲染。**工具分组 = 连续段**：MessageToolCallGroup 对每个 tool-call part 各渲染一次，分组单位为消息内连续 tool-call 段——每个视觉锚点（思考块/文本/图片等一切非 tool-call part）切割分组，仅视觉上连续的工具归为一组、渲染在消息原位；**折叠语义与思考块同构**（MessageReasoning）：默认收起为「工具调用 × N」摘要行（恒渲染 + chevron），运行中自动展开组内全部条目（immediate 边沿对齐——组随首个 tool-call part 挂载时 running 已 true）、完成自动收起、头行点击手动切换（手动收起后运行期不再强开）；组展开只到工具卡行这一级，单条卡调用参数恒默认收起（argsOpen 点头行才展开）。**状态指示 = 安静即成功**：成功态无任何 indicator，仅失败显示红警示（单条卡与组摘要行同规则）。

### 8.3 gateway 工具面接线与会话持久化（M3 实施）

- **gateway sidecar（main/gateway/manager.ts）**：主进程只管生命周期；**每 workspace 实例独立 spawn 自己的 sidecar**（多项目并行，端口/DB/boot 项目 env 全部按实例注入——无「复用已有实例」分支）。凭证：透传 `ANFOGAME_GATEWAY_TOKEN` 优先，未配置生成随机 token（仅壳与子进程共享）。bun 可执行解析：`ANFOGAME_BUN` → PATH 扫描 → `~/.bun/bin` → fnm 全局，均不中 `E_GATEWAY_BUN_MISSING`。就绪轮询 `/health`（20s 超时 fail-fast，含 stderr 尾迹）；workspace 关闭只终止自己 spawn 的子进程（R6 显式 PID）。**崩溃自愈**：sidecar exit 时清空 `ensure` 的 memoized clientPromise——下次 gateway 域调用（会话列表/装载/工具）自动重 spawn；不清空则 memoized 死 client 让全部 gateway 功能静默死亡且永不恢复（刷新后「会话列表空载且无横幅」即此形态的表现面）。配套：renderer `loadSessions` 失败全量可见（业务错误用 code，传输层异常归 `E_SESSIONS_LOAD` 横幅），装载失败保留既有列表不清空。
- **统一出站出口（main/gateway/client.ts）**：壳内一切 gateway HTTP 调用单点（业务代码禁裸 fetch），目标恒 loopback、`redirect: 'error'`。信封 `{c,data,message}` 解包唯一在此；非 200/非 JSON/形状违约 fail-fast `E_GATEWAY_BAD_RESPONSE`。工具调用经聚合面 `POST /tools/:name`（与 MCP/HTTP 驾驶者同一审计管线），业务与传输失败都以结构化 `ToolOutcome` 返回（`isError` 工具结果回传模型，run 不因单次失败中断，模型可自纠）；壳 UI 的严格形态（callToolStrict）业务错误上抛交 IPC 信封。
- **工具契约（chat/gateway-tools.ts）**：executor 返回结构化 outcome，包装为 SDK `{output, isError:true, output:{code,message}}`；schema/description 仍从 `@anfogame/gateway/schema` 派生（P0 契约不变）。electron-vite main 段 `@anfogame/gateway` 加入 bundle 排除名单（exports 指向 TS 源码，external 后 require 无法加载；P0 时 buildGatewayTools 未被引用被 tree-shake 掩盖了该问题）。
- **agent 装配**：`new Agent({ ..., tools: buildGatewayTools(executor), systemPrompt })`。**模型面无项目 id**：工具面 schema 无 projectId 入参（SSOT 本就不含），作用域由 gateway boot 绑定承担（gateway-tools.ts 头注释同口径）；executor 由 ChatService 每次按当前会话注入（GatewayClient.callTool 回填 `x-anfogame-session` 头做记账归属）。systemPrompt 为工具面语义简报（会话绑定项目上下文、editor_*/test_run 迭代、sand3d 3D 资产、res:// 路径监禁、审计归属；不含 project_*——建项目/登记是壳 UI 概念）。
- **会话持久化（SSOT = gateway SQLite）**：`chat_threads` 表（id/session_id/**project_id**/title/snapshot/archived_at/时间戳），恒项目绑定（创建时校验项目存在且未归档）；一个 thread 1:1 一个 gateway session（`POST /chat-threads` 即 beginSession，source=http/agent=shell-chat，工具调用记账经 `x-anfogame-session` 归属）。快照 = `AgentRuntimeStateSnapshot` 全量 JSON，每次 run 终态整体覆盖（自收敛）；run 前从会话历史 `agent.restore()` 播种。持久化失败不吞（日志留痕）也不改 run 终态。thread 与 session 行解耦：删 thread/删项目保留 session（记账历史不丢）。**归档软删**：`archived_at` 标记 + 列表默认过滤（无解除归档面，管理 UI 后续）；`GET /chat-threads?projectId=` 按项目 reload（侧栏数据源）。渲染投影 = `chat/snapshot.ts` 从快照派生 `ChatMessage[]`（与事件投影同一目标模型；text/reasoning/tool-call 投影，image/file/media 忽略，结构守卫违约 fail-fast）；**tool-result 全量收集**——result 在相邻 `role=tool` 消息（不在 assistant 消息内），收集范围限「本消息」会漏掉全部结果（历史装载工具卡恒 running 无输出，实测教训）；**视觉连续合并**——快照把一轮 think-act 拆为多条 assistant 消息（「无思考、纯工具」续条常见），相邻消息「尾工具 ↔ 头工具」在 UI 视觉连续，投影时并成单条 ChatMessage（否则消息边界切割工具分组）；**宿主注入 user 消息不投影**——SDK beforeRun hook 的 `<hook_context>` 上下文与 run 提醒以 `role=user` + `metadata.displayRole:'system'` 落快照（必须保留：模型上下文与 restore 播种依赖），SDK 契约即「displayRole: "system" 对 client transcript 隐藏」，投影按此标记过滤，否则舞台会把它按 role=user 右对齐渲染成「用户发的」。
- **标题落定（main 单点，2026-12-03 重构）**：会话标题在 **run 终态由 main 对占位标题改名**（`settleThreadTitle`：占位标题 + 快照首条「真实用户」文本——`firstUserTextFromHistory` 跳过 displayRole=system 宿主注入——经 `titleFromText` 截断 ≤24 字符后 gateway PATCH；mock 同机制内存改名）。失败仅留痕不改 run 终态（与快照持久化同风格）；renderer 在 run-finished 后重拉会话列表（`loadSessions`）收敛显示。替代旧机制——renderer 曾在 draft 转正时记瞬态 `pendingFirst*`、run-finished 后经 `chat:threads:rename` IPC 改名，该链路在任何生命周期断档（app 重启/dev 热重载、首条消息发送失败后换进程重试、run 中切走会话、run 期间关窗）下都会**永久丢失标题**（实测：连接未配置时建线程 → 一小时后重发成功 → 标题恒「新会话」），且改名 IPC 面已随之拆除（`chat:threads:rename` + `ChatService.renameThread` 删除；gateway PATCH 与 `GatewayClient.renameThread` 保留供落定使用）。占位标题常量 SSOT = gateway `CHAT_THREAD_PLACEHOLDER_TITLE`（api.ts 导出，app.ts createThread 缺省消费），壳侧 `shared/title.ts` 零依赖镜像（renderer 不打包 gateway），跨包漂移由 `tests/thread-title.contract.test.ts` 对比两常量锁定。
- **gateway HTTP chat-thread 面**：`POST/GET /chat-threads`（create 必带 projectId；list 默认过滤已归档、`?projectId=` 过滤）、`GET /chat-threads/:id`、`PUT /chat-threads/:id/snapshot`、`PATCH /chat-threads/:id`（{title?, archived?} 至少一项）、`DELETE /chat-threads/:id`，全部挂 token guard；body zod `.strict()`。契约模块 `src/http/api.ts`（body schema + DTO 类型）经包导出 `@anfogame/gateway/api` 供壳侧派生类型。app.ts 补 `onError` 统一映射：GatewayError → 200 + 错误信封，非业务错误 → 500 E_INTERNAL（日志留痕）。错误码全集见 openapi.yml EnvelopeError enum（新增 `E_PROJECT_NOT_SELECTED`：未指定 projectId 且无全局选中）。
- **IPC 面（shared/ipc.ts SSOT）**：workspace 级 `chat:threads:list/new/archive/select/delete` + `chat:send/abort/events`（send 载荷 `{text, connectorId, modelId}`；abort 载荷 `{threadId}` 定向中止）+ `chat:providers/connectors/connector:save/delete/test`（连接管理，per-send 选择语义见 §8.2 模型连接条目）+ `shell:embed/release/stage-rect/events`（全部按 sender 窗口路由到所属配套会话）；manager 级 `project:read-meta/create/update/precheck` + `app:launch-project/running-projects` + `dialog:pick-directory` + `app:companion-status`（send）。归档/删除仅目标会话运行中拒绝（`E_CHAT_RUNNING`，renderer 侧前置禁用 + main fail-fast）；新建/切换会话与全部设置类操作运行中放行（多会话并行，见 §8.2 run 生命周期）。`chat:threads:select` 载荷含 `lastError`（快照 SSOT 的上次 run 失败原因，见 §8.2 run 失败可见性）。
- **manager 页数据面（composables/useLauncher.ts）**：项目清单 = localStorage 路径列表（`anfogame.project-paths`）+ 逐行 `project:read-meta`（磁盘事实源 project.json，失同步以磁盘为准）；添加 = 选目录 → precheck → 缺插件/补丁时确认安装 → 写 project.json + 入列（入口：空态行内链接「添加已有项目目录」直选目录；有列表时不设独立底部按钮，走「新建项目」对话框的「添加已有项目」模式）；「移除出列表」即归档（运行中禁移除，防运行配套失去停止入口）。**启动按钮三态**（`rowPhase` 纯函数）：默认 = 分体按钮（中性 outline 样式，不与标题区 primary 抢层级；主区 `app:launch-project` mode=window；下拉「静默启动」= mode=silent，ui/dropdown-menu 按 reka-ui 官方形态手写落位——CLI add 在本仓不可用；下拉另承载「编辑项目 / 移除出列表」，菜单项 SSOT = `launcher/ProjectMenuItems.vue`；已启动态动作区另有 ghost「⋯」菜单，复用同一组菜单项——两种形态下移除都在运行中禁用，保持「先停止再移除」不变式）/ 启动中（invoke 在途 loading）/ 已启动 = 「停止」（危险确认后 `app:stop-project`，全套终止）+ 「打开窗口」ghost **常驻面**（窗关任意起源可见；静默起源 `detachOnClose` 窗口开着时也可见——关窗仅脱钩配套继续，点击 = 聚焦；窗起源窗口开着时隐藏）。**运行信息单源 = `app:companion-list`**（`infos` 按 projectId 索引；广播 `app:companion-status` 作失效信号重拉）。项目卡（li）是一个竖向两段结构：上段 = 项目信息（图标/名称·描述·路径/动作），下段 = 运行信息块（无独立 border/bg，平铺在卡内，不另套卡片）。行内信息块方案 A「地址行即状态」：gateway HTTP / editor WS / MCP URL 三行（`companionAddresses` 唯一生成点），starting=转圈、ready=地址浮现、error=红点红文 + 行内 Alert 显 detail；token 掩码（`tokenMask` 前 6 位）+ 复制完整值。运行态徽标只保留「异常」；启动中（动作按钮 loading「启动中…」）与已启动（动作区 + 运行信息块）均不挂徽标。launcher 窗布局：项目列表滚动区占满，品牌「AnfoGame」+「新建项目」放在**底部栏**（`bg-muted/40` + `border-t`，与正文背景略作区分）；项目卡带阴影（`shadow`）。
- **MCP 鉴权（项目属性，编辑/新建项目对话框）**：新建/登记（三模式）与编辑项目的对话框内提供「MCP 鉴权」开关（默认关闭 = `optional` 免鉴权）；launcher 行内不再放开关，运行中实例的实际模式由运行信息块 auth/token 行展示。落盘 = `<项目>/.anfogame/project.json` 的 `mcpAuth`（`required|optional`；新建/登记显式写入，编辑仅在用户改动时回写——不写 = 未显式设置，继承 env）。**解析单点 = `main/mcp-auth.ts`**：project.json 显式值 > env `ANFOGAME_GATEWAY_MCP_AUTH` > 内置默认（`optional` = 免鉴权）。解析结果两处消费：对话框开关初值（解析后的生效值）与 sidecar spawn（注入 env 的生效值，**spawn 期定档 → 改设置不动运行中的实例**，下次启动生效）；`app:companion-list` 另投影运行中实例的实际模式（`CompanionRuntimeInfo.mcpAuth`）。作用面**仅 `/mcp`**：免鉴权 = 外部 MCP 客户端不带 Authorization 头即可接入（带头仍校验，错凭证仍 401）；tools/audit/sessions/chat-threads 恒 fail-closed。免鉴权期间 token 仍生成（工具面要用）但无展示面。审计面标注免凭证调用（`tool_calls.unauthenticated`）。运行信息块 auth/token 行按运行中实例的实际模式分流：`required` → token 掩码 + 复制完整值；显式 `optional` → 仅「未启用鉴权」说明行（不展示、不提供复制 token）；未显式设置（继承 env/内置默认）→ 整行不渲染。显式与否由 DTO 的 `mcpAuthExplicit`（磁盘是否显式写 mcpAuth）承载，避免把「默认免鉴权」误显示成用户主动关闭鉴权。
- **workspace 绑定（composables/useWorkspace.ts）**：projectId 取自窗口 query（不可切换）；`runningThreadIds`（ChatEvent threadId 驱动的在途 run 集合，多会话并行）为侧栏运行指示单源；draft 占位会话生命周期（新建 → 首条消息 `chatThreadsNew()` 转正（gateway stamp 本窗项目）→ 切走清理）；配套状态徽标消费 `app:companion-status`（gateway/editor starting|ready|error）。状态单源在 main（`CompanionSession.status`），renderer 重载后经 `app:companion-status-of` 拉取回填 + 订阅推送双保险——刷新/重载不再恒显 starting，关窗仍停配套（closed → dispose）。
- **项目感知试玩与场景预览（workspace GamePreview.vue，每窗独立 EmbedController；入口于 2026-12-08 移除、组件与机制留盘）**：launcher 参数化（`launchGodotProject` 直启内核，PlayTarget 三臂 demo/project/project-scene）；`EmbedController.embed(PlayTarget)` 恒收编本窗绑定项目（按配套项目目录直启带渲染实例并 `--wid` 收编，不经编辑器；project-scene 臂可直跑项目内指定场景，见 §10）；运行态与页面操作解耦（切会话不打断），floating 降级展示 reason，窗关闭随配套 dispose。stage div 经 stage-follow 帧采样上报矩形（M0 跟随链路复用；多窗各自独立 worker 与时序门）。
- **mock 模式 thread 面**：内存假会话（单一 ephemeral，uniform renderer 契约），不触碰 gateway——mock 冒烟无需 gateway 就绪（但需 gateway spawn 以列表会话；见 smoke 脚本）。合成流节奏 `MOCK_TICK_MS=250`：冒烟可观测量级——工具卡等瞬态 UI 的 DOM 存续窗口 ≈ 一个 tick，必须大于 CDP 轮询周期（150ms）才能被活体断言命中（原 24ms 低于轮询分辨率，断言结构上不可能通过）。
- **活体冒烟教训（chat-mock-smoke.mjs）**：CDP 端口随机化（9000-9999 择空闲）——固定端口的僵尸实例会截胡连接，让冒烟驱动一个主进程 IPC 已死的旧实例（症状：UI 在但 invoke 永不 resolve）；退出清理必须 `spawnSync` 同步树杀（异步 spawn + 立即 exit 竞态泄漏）。僵尸清理按可执行路径过滤（`Path -like '*ai-godot*'`），不按镜像名扫杀（R6 同精神）。launcher 清单预种后必须显式 reload——launcher 行只在挂载期读 localStorage，无 reload 时行渲染依赖残留凑巧命中（断言假阳性）；脚本同样做清单备份/还原（seed 覆盖真实清单）与夹具 finally 清理，失败路径也零残留。

### 8.4 主进程挂死根治（M3 排查定案）

- **根因**：`SetWindowPos` 对被收编窗口发同步跨进程消息（`WM_WINDOWPOSCHANGING`），**无超时语义**——Godot 渲染实例主线程恰在 GPU 初始化/场景加载卡顿时，Electron 主进程消息泵被内核级无限期阻塞。症状全家桶：窗口 Responding=False、**CDP 服务同在主进程一起死**（冒烟脚本 evaluate 永挂）、IPC 全停、事件流冻结。间歇性 = 取决于 Godot 启动时序（挂死猎手修复前 3/3 在 2-7s 内复现）。`SendMessage` 族无超时是 Win32 语义，IsHungAppWindow 前置守卫只挡「已挂起」窗口，挡不住「检查时健康、调用窗口期卡死」的竞态。
- **根治**：窗口手术整体挪出主线程——`win32/rect-worker.ts`（koffi FFI worker，electron-vite main 第二入口产物 out/main/rect-worker.js）+ `win32/rect-scheduler.ts`。主进程 user32.ts 仅保留只读查询（IsWindow/IsWindowVisible/EnumWindows——不发跨进程消息，安全），SetWindowPos 声明与调用只存在于 worker。
- **调度器语义（单飞 mailbox，latest-wins）**：同一时刻至多一个手术在 worker 执行、至多一个最新任务在 inbox；in-flight 未归期间新 place 只覆盖 inbox（绝不排队堆积，背压天然收敛），ack 后派发 inbox 最新。**超时重建**：place 入口无条件卡死探测（in-flight 超 5s → 终止 worker 重建并派发 inbox；探测不能藏在 flush 成功路径内——in-flight 卡住时 flush 被单飞门拦下，探测会永不执行）；孤儿线程的迟到 ack 按任务 id 丢弃；重建后首次成功 ack 触发 `onRecovered` → `EmbedController.reapplyRect()` 重放当前矩形（抹平孤儿残留旧手术的一次性回归）。worker 只做 `IsWindow` 失效跳过，**不做挂起跳过**（§4.4 已知观察：对健康 --wid 窗口恒真，曾致跟随永久停止）。
- **验收证据**：挂死猎手（scripts/hang-hunter.mjs，零 LLM）2×300s 心跳全绿（修复前 2-7s 即挂）；真实全链验收一次通过（含 demo 收编 + 项目试玩两次窗口手术）。

### 8.5 agent 扩展：MCP server 工具 + skills（2026-12-02 落地）

chat agent（轻量 `Agent`）的工具面从「gateway 聚合」扩为「gateway + MCP + load_skill」，配置 UI 挂 workspace 侧栏（统一 SettingDialog 的 MCP tab，原 McpSettingsDialog 已并入）。机制与取舍：

- **配置面（chat/mcp-config.ts）**：Cline settings 兼容格式 `{ "mcpServers": { "<name>": 条目 } }`；条目 = 扁平 transport（stdio `{type,command,args?,cwd?,env?}` / `{type:'sse'|'streamableHttp',url,headers?}`）+ 注册级 `disabled?`/`timeout?`（settings 键 timeout → SDK 注册级 timeoutSeconds）。两层：项目 `<项目>/.anfogame/mcp.json` + 全局 `~/.anfogame/mcp.json`，**同名项目覆盖全局**。条目校验 SSOT = SDK `parseMcpServerRegistration`（本地零复制 schema；契约测试锁 shared DTO ↔ SDK round-trip）。写回 = temp 文件 + rename 原子替换。保存名三层防线：字符集受限、不含 `__`（SDK MCP 工具命名分隔符）、不与 gateway `TOOL_NAMES`/`load_skill` 冲突。
- **连接面（chat/mcp-controller.ts）**：`InMemoryMcpManager` + `createDefaultMcpServerClientFactory`（stdio/SSE/streamableHttp）+ 每连通 server `createMcpTools`（工具名天然 `<server>__<tool>`，单次调用超时 30s）。**agent 生命周期级**：`ensureAgent`（首次 send）与 `chat:mcp-servers`（设置对话框）共享同一 `ensureConnected` 单飞；**per-server 隔离**——连接失败仅记 error 状态并跳过该 server 工具，其余照常（外部依赖天然可能挂；状态经 IPC 可见，不静默）。`disabled` server 不连接不产生工具。
- **错误分界（fail-fast vs 隔离）**：配置文件 JSON/结构损坏 = `E_CHAT_MCP_CONFIG` fail-fast（首抛于 ensureAgent/配置读取，message 带文件路径）；单条目 schema 不合法 = 隔离进 invalid 清单，状态面以 `transportType: 'invalid'` 的 error 行可见；删除不存在的 server = `E_CHAT_MCP_NOT_FOUND`。
- **skills（chat/skills-controller.ts）**：三根目录按优先级 `项目 .anfogame/skills` > `~/.anfogame/skills` > `~/.agents/skills`（用户通用技能库），同名先到先得。解析 SSOT = SDK `parseAgentSkillMarkdown`（Agent Skills 规范严格：frontmatter name+description 必填），坏技能隔离进 skipped + warn。**run 生命周期级**：`hooks.beforeRun` 每轮重扫磁盘，经 `appendContext` 注入 `<available_skills>` 索引（无技能不注入 hook context 消息）——技能改动下一轮 run 即生效，无需重建 agent；`load_skill` 工具调用时重扫读盘（新鲜读），名字监禁（首字符字母/数字 + 单段 slug，无路径穿越面）。
- **重建语义（chat:agent-reload / 配置 save·delete；2026-12-03 起运行中放行）**：配置写盘即时 → `rebuildAgent` = MCP 控制器替换——旧控制器被在途 run 的工具闭包引用时挂 `pendingMcpDisposals` 延迟销毁（最后一个 run 终态统一 dispose，SDK 负责终止其 spawn 的 stdio 子进程，R6），空闲则立即销毁；下次 send `ensureMcp` 以新配置重建（Agent 每 send 重建，无需单独置空）。历史 SSOT = gateway 快照（`restore()` 每 run 重播种），替换零损失。手工改配置文件经对话框「重载配置」或重开 workspace 生效（无 fs watch）。
- **IPC 面（shared/ipc.ts SSOT）**：`chat:mcp-servers`（有效面 `McpServerView[]`，mock 模式恒 `[]`）、`chat:skills`（`SkillView[]`）、`chat:mcp-config:get`（`{layer}` → 原始条目，坏条目不回显）、`chat:mcp-server:save/delete`（`{layer, name, entry}`）、`chat:agent-reload`；全部 workspace 级按 sender 窗路由。renderer 入口 = SessionSidebar footer「设置」按钮 → SettingDialog 的 MCP tab（有效面 + 两层 CRUD 表单；技能为独立只读 tab，重载按钮在 MCP tab 头）。
- **边界**：v1 不支持 MCP OAuth（远程鉴权走 headers 手动带 token）；只桥接 tools（resources/prompts 不做）；mock 模式跳过全部扩展；`metadata`/`oauth` 等手工写入的 SDK 高级字段经 UI 重存会丢弃；MCP 配置不进 gateway MCP 面（外部 agent 驾驶者不吃这套配置）。
- **验证**：无 LLM 单测 65 例（fake client factory 进程内测连接隔离/单飞/工具桥接、临时目录测配置与技能、契约 round-trip）；真实 stdio server + 真实 LLM 的活体验收显式触发（不入默认测试集）。

### 8.6 chat 图片附件全链路（2026-12-03 落地）

用户在 composer 附加图片（参考图/设计稿/截图反馈）发多模态模型；SDK 机制实证与限额见 [clineSDK.md §4.2](clineSDK.md)。

- **数据流**：三入口（Paperclip 文件选择 / 拖拽到输入区 / Ctrl+V 粘贴截图）→ 附件暂存区（useStageChat 模块单源 `attachments`，与 onNew 共享）→ IPC `chat:send` 载 `images`（path 型 = 本地文件 main 读盘；dataUrl 型 = 剪贴板截图）→ main `chat/images.ts` 归一化 → `AgentMessage(user)` content 混排 image parts（**统一 dataUrl string**；`metadata.imageNames` 记附件名）→ `agent.run(userMessage)`（AgentRunInput 消息形态，id/createdAt 调用方构造）→ SDK/AI SDK 转 `image_url(data URL)` 发端点。快照/restore/gateway PUT 零机制改动（image parts 原样入快照，后续每轮请求历史图片持续可见）。
- **归一化（chat/images.ts，纯函数 + readFile 注入）**：数量 ≤4；MIME 白名单 png/jpeg/gif/webp；**magic bytes 嗅探权威**（四种格式签名；与声明 mediaType 不符即 `E_CHAT_IMAGE_TYPE` 拒绝，防扩展名伪造——path 与 dataUrl 两分支同规则，dataUrl 分支 base64 严格 round-trip 校验）；编码 ≤5MB / 解码 ≤6MB（`E_CHAT_IMAGE_SIZE`）。限额常量 SSOT = `shared/ipc.ts CHAT_IMAGE_LIMITS`（renderer 前置校验与 main 域校验共源，双保险；main 是权威信任边界）。错误码族 `E_CHAT_IMAGE_COUNT/_TYPE/_SIZE/_READ/_BAD_DATA_URL`。
- **归一化前置时机**：`runAgent` 在 `pickSendConnector` 之后、`gateway.ensure()` 之前完成（本地廉价校验先于 sidecar spawn，fail-fast 不留到 run 期）；`send` 空文本且无图才拒 `E_CHAT_EMPTY`（契约层允许纯图消息；UI 层 composer 要求非空文本——aui 空输入门控，纯图为后续增强项）。
- **renderer 回显双路径**：发送路径 `appendUserMessage(state, text, images)` 本地 append（附件用 objectURL 预览源）；run 终态/切会话 `projectSnapshotMessages` 投影 image part → `ChatImagePart{dataUrl, mediaType, name?}`（name 按 `metadata.imageNames` 与消息内 image part 顺序对齐；异常形态防御跳过）→ aui `ImageMessagePart` → 用户气泡 `#image` slot 渲染缩略图（`MessageImage.vue`，max-h-40）。**objectURL 生命周期**：附件预览恒 objectURL（省一次 base64 内存拷贝；path 型与 dataUrl 型统一），在投影重置点（切会话重置 / loadHistory 快照回填替换消息后）统一回收——消息回填后渲染源已是 dataUrl；移除附件立即回收。**draft 转正重置 bug 顺手收敛**：promoteDraft 引起的 selectedSession.id 变化曾误触发 watch 会话切换分支清空投影（首条用户消息闪没到 run 终态回填才恢复）——`skipNextReset` 标志让转正走「身份替换、投影连续」。
- **附件入口细节**：`webUtils.getPathForFile`（preload 暴露；Electron ≥32 renderer 无 File.path）取文件路径，剪贴板 File 无路径 → FileReader 转 dataUrl 型；拖拽只认图片类条目（非图片静默忽略不弹错）；粘贴含图片才接管（preventDefault 防占位内容入输入框，纯文本粘贴不拦截）；文件 input change 后清 value（同名重选）。
- **provider 目录刷新（2026-12-03）与 vision 标注**：目录模型条目改 `{id, vision}` 形态（`ProviderModelView`；有效集运算在 connectors.ts 按 id 适配）。清单：MiniMax `MiniMax-M3.1-Flash`/`MiniMax-M3`（均视觉；M2.x 移除）；DeepSeek `deepseek-flash`（V4.1 原生视觉）/`deepseek-v4-pro`（文本；deepseek-chat/reasoner 已停用移除）；GLM `glm-5.4`/`glm-5.3-flash`（视觉）/`glm-5.3`（文本，与 5.4 的差异保留；4.x 全移除）。**vision 标注只作提示不作门控**（标注可能过时）：composer 有附件且所选模型目录标注无视觉 → 非阻塞警告行；customModels 自填/目录外模型不提示（`visionOf` 返回 null）；端点 400 由 fail-fast 结构化透出兜底。选择器与连接编辑面板 vision 模型带图片角标。存量连接旧模型发送被既有 `E_CHAT_NO_CONNECTOR`「模型清单已变更」结构化拒绝（重选即恢复，无新机制）。
- **边界与取舍**：SDK 单请求累计媒体 8MB——历史图片堆叠超限时 SDK **静默占位替换**超出部分（run 不中断、模型看不到被替换的图；main 预检只拦单图/数量，不累计历史）；快照含 base64（≈1.33× 原图/图）全量覆盖自收敛，量级可接受，媒体库引用化（落盘 + restore 水合）留作量增后的增强；明确不做：视频输入（SDK 消息模型无 video part）、剪裁压缩、aui 原生 attachment 运行时、assistant 生成图。
- **验证**：`chat-images.test.ts`（嗅探四格式 + 未知/过短、normalize 正反例：path/dataUrl 混排、伪造扩展名、超限、非法 base64/dataUrl、读盘失败、空入参、IPC 守卫 images 分支）；chat-snapshot/projection 扩展 image 投影与 append 用例；connectors 适配新目录形态 + vision 标注断言。真实多模态端点冒烟（deepseek-flash 单图）显式触发、不入默认测试集。

## 9. renderer 样式与对话框基建（原型阶段）

- **视觉基线（2026-12-08 定为约束）**：壳 renderer 的视觉基线以 `apps/shell/components.json` + `assets/main.css` 为唯一事实源，四条不可默默改动：
  ① **圆角族保留** —— `--radius: 0.625rem`（10px），组件按 sm 8 / md 10 / lg 12 派生，xl 起按倍数；**不做方角化**。任何"方角 / 极小圆角"方向的重设计须先与用户确认，不得当作默认执行。
  ② **字体分工** —— 正文 `--font-sans` = Inter Variable（未显式声明 CJK 回退，中文由系统兜底）；`--font-mono` 仅服务代码块、路径、端口与数值。
  ③ **色彩** —— 中性灰阶 OKLCH 令牌 + 语义槽（primary / secondary / muted / accent / destructive / warning / success）。
  ④ **主题** —— 亮暗双主题 class 策略，`.dark` 挂 `<html>`。
  重设计可以做，但这四条是基线；改基线 = 改系统，须同步改本节、`components.json` 与 `main.css`。
- **Tailwind v4 + shadcn-vue（`reka-nova`）**：`@tailwindcss/vite` 进 renderer 插件段；`components.json` 现状 = `style: "reka-nova"` + `font: "inter"` + `baseColor: "neutral"` + `cssVariables: true`；后续组件一律 `shadcn-vue add` 从该契约拉取，类名合并单点 `lib/utils.ts cn()`。（2026-12-08 更正：本节此前写作 `style: "reka-lyra"` 并称「方角锐利 + mono 字体」，与 `components.json` 及 `main.css` 实际不符；`style` 一旦变更须同步回改本行。）
- **亮暗双主题**：shadcn 令牌集（background/foreground/card/popover/primary/secondary/muted/accent/destructive/border/input/ring/chart-1..5 + `--radius`）定义在 `assets/main.css` 的 `:root`（亮）与 `.dark`（暗，中性灰阶 chroma 0；早期"navy 调"说法已不成立）；class 策略 `@custom-variant dark`，`.dark` 挂 `<html>`（index.html 默认带），切换 = renderer `classList.toggle('dark')`，选择持久化 localStorage（`anfogame.theme`，useTheme 单点，启动恢复）。`@theme inline` 完成令牌 → Tailwind 颜色/圆角映射；默认字体 `--font-sans` = Inter Variable（未显式声明 CJK 回退，中文由系统字体兜底），`--font-mono` = ui-monospace/Cascadia Code/JetBrains Mono/Consolas + 雅黑（仅用于代码、路径与数值）。Tailwind 扫描根显式声明 `@source '../'`（= src/renderer/src），不依赖自动检测隐式根。
- **对话框/抽屉（@anfo/vite-dialogs-plugin）**：renderer vite 插件单点注册（electron.vite.config.ts，`dir = src/renderer/src/dialogs`）；`*Dialog.vue` / `*Drawer.vue` 落盘即自动登记为 `import { dialogs } from 'virtual:dialogs'` 的类型安全调用——props 与 expose 全推导（生成 `dialogs.d.ts` 随库提交，插件在 dev/build 启动时重生成）。组件内 `useDialogContext<T>()` 取 resolve/reject，`defineExpose<DialogExposed<T>>(createDialogExpose<T>())` 声明返回类型；无值 resolve 分支不存在 `value`，调用侧按 `'value' in result` 收窄。每个对话框是隔离 `createApp`：需共享插件时 `configureDialogs({ use: [...] })`；**页面根级 provide 不跨 Vue app 边界**——凡依赖 app 级上下文的生成件（当前为 reka `TooltipRoot` 强制注入的 `TooltipProviderContext`）都必须在**对话框自己的根**再包一次（设置对话框已包裹；2026-12-06 实测：漏包时 MCP 面板挂载即抛 `Injection TooltipProviderContext not found`，把 `instance.subTree === null` 的半挂载子树留在树里，后续切 tab 的 patch/unmount 连锁报 `Cannot read properties of null (reading 'emitsOptions' / 'type' / 'parentNode')`——栈顶落在 `shouldUpdateComponent`，与动因位点相隔很远，排查需从「首个 Injection 报错」入手而非该栈）。**类型源（实测教训）**：插件 1.0.8 生成的 d.ts 引用外部包 `vue-component-type-helpers`，vue-tsc 3.x 不再随发、全树缺失时类型机械**静默降级为 any**（props 槽漂移成 expose 值，调用侧检查失真且无报错）——shell 以精确 devDep `vue-component-type-helpers@3.3.14`（与 vue-tsc 同版本）顶替；插件 1.0.9 起已改为内联 helpers 进生成前导（self-contained），devDep 已移除；2026-12-02 依赖从本地 link 切换为线上 ^1.0.9（本地 checkout 移除后 junction 断链，dialogs.d.ts 的 runtime 导入路径随再生成切到 pnpm 副本）。
- **原型→真实交接（2026-12-02 落地）**：原型约束（零功能/仅交互样式）已解除——项目 CRUD（三模式）、会话 CRUD（恒项目绑定 + draft 转正 + 归档软删）、GamePreview 实机收编、Agent Chat（MiniMax M3 写死 + thinking 渲染 + 工具卡）全部接真实机制；旧原型废止组件（ProjectsSidebar/ChatPanel/ThreadList/ToolCard/store/EmbedStage/ProjectPanel）已物理删除，机制层（chat/projection.ts、chat/runtime.ts、stage/stage-follow.ts、stage/useStageFollow.ts）保留复用。UI 约定沿用（无角色标签、空态无容器、无顶栏、主题切换在侧栏 footer、4px 网格间距、chrome 层 px-3 / 舞台层 px-6、会话行缩进 pl-6/8 对齐）。**文件管理器面板已废止（2026-12-06 移除）**——workspace 右列回到 `GamePreview.vue`（实机预览 + 场景选择器）；**右列预览入口已移除（2026-12-08）**——workspace 回到两栏（会话侧栏 + 舞台 agent chat），`GamePreview.vue` 与 embed / stage-follow 机制留盘未挂载（`useProjectScenes` / main 侧 embed 通道保留，无消费方）；`FileManager.vue` / `file-manager/FileTreeItem.vue` / `composables/useFileManager.ts` 物理删除，底层 fs 机制（main/fs/*）留盘备用（见 §10.2）。
- **滚动基建（anfo Scroll + AutoScrollView，2026-12-03 落地，移植自 deploy-anfomovie 快照提取件）**：三层体系——① `components/anfo/Scroll.vue`（与 CLI 生成的 `components/ui/` 区分的自研基础件）：滚动容器 + 自绘 overlay 细滚动条（6px 胶囊滑块；原生滚动条不支持 CSS transition，做不了「默认隐藏、hover/滚动渐显」，故隐藏原生条自绘滑块）；轴 `y`/`x`/`both`；滚轮路由固定规则（双轴可滚时普通滚轮垂直、shift+滚轮水平显式接管、ctrl/⌘ 与到达边界放行滚动链）；ResizeObserver+MutationObserver 驱动滑块几何重算；expose `scrollTo/scrollBy/recalc/viewport`（viewport = 真实滚动元素，供封装件直接读写 scrollTop/scrollHeight）+ scroll 事件再抛出。② `components/AutoScrollView.vue`：贴底跟随行为封装——onScroll 只更新 nearBottom 不强制滚动（强滚会把用户拉回底部表现为「滚不动」）；内容变化（childList+subtree+characterData 三开，覆盖流式文本/markdown 增高/列表新增）经 MutationObserver 且 nearBottom（距底 ≤80px）时 scrollToBottom，用户上翻阅读不打断、滚回 ≤80px 自动恢复；距顶 ≤40px emit `reachTop`；prepend 经 `preserveScrollPosition` 按高度增量补偿视口（补偿滚动被一次性标记排除不误触发 reachTop）；**`initialToBottom=false` 跳过挂载初始滚底（本项目扩展项）**——完成后手动展开/一次性插入的内容应停在开头，流式跟随不受影响（nearBottom 初始仍 true）。③ 业务区挂载：全 7 个纵向滚动区（messages/思考/工具结果/会话列表/项目列表/设置内容）挂 Scroll（文件树滚动区随文件管理器面板废止删除），其中流式/内容增长三区（StageMessages messages、MessageReasoning 思考、MessageToolCall 结果）加 AutoScrollView 贴底跟随。取舍：拖拽态滑块 = primary 纯色（`--primary` 随主题切换），不用源项目品牌渐变（本仓无 `--anfo-primary-from/to`，不为此加变量）；消息区不用 assistant-ui `ThreadPrimitiveViewport`（0.0.8 自带贴底）而统一走 AutoScrollView——全区域同一套机制与滚动条视觉，且收敛对 0.0.x 包的调用面，发送/run 启动滚底由 StageMessages `watch(state.isRunning)` 补齐；切换会话滚底零接线（App 以 `:key` 重建子树 → 挂载初始滚底，loadHistory 异步插入时 nearBottom 初始 true 经 MutationObserver 跟随，双保险）；composer textarea 与 markdown `pre` 保留 UA 原生滚动条（受控 textarea 无子内容无法包裹；pre 在 v-html 字符串内无法挂 Vue 组件）；工具入参区不设 overflow-x 类（pre-wrap+break-all 任意字符折行，永不横滚）；`reachTop`/`preserveScrollPosition` 能力保留暂无消费方（loadHistory 全量装载无分页）；使用约定 = 尺寸约束类（max-h-*/flex-1 min-h-0）放 Scroll 根节点、布局/内边距放 slot 内容包裹元素或 viewportClass。
- **分栏基建（ui/resizable，2026-12-03 落地，同构自 deploy-anfomovie 快照的 shadcn-vue 三件套）**：`components/ui/resizable/`（ResizablePanelGroup/ResizablePanel/ResizableHandle，底层 reka-ui Splitter 原语，零新依赖；CLI add 在本仓多 tsconfig 结构下不可用，按官方源手写同形态落位——项目无 `@vueuse/core`，class 剥离用手写 `computed` 解构替代 `reactiveOmit`）。业务用法两级分栏：workspace 两栏（App.vue：侧栏 12–32% / 舞台 min35%，`autoSaveId="workspace-layout"`，面板 id = sidebar/stage；右列 `preview` 面板于 2026-12-08 随实机预览入口移除，reka 以面板 id 组拼持久化键 → 面板集合变化后旧比例自然失效并回落默认值，行为无害）——**文件管理器面板移除后已无二级分栏**（原 `autoSaveId="file-manager-layout"` 随 FileManager 一并废止）。比例经 localStorage 持久化（面板必配 `id`）。布局约束：Group 默认类 `h-full w-full` 靠父级链给确定高度（flex 场景组挂 `flex-1 min-h-0`，祖先逐层 `min-h-0`）；面板内容布局写在面板内包裹元素（ResizablePanel 纯透传）；分隔线由 Handle 的 `bg-border` 1px 线承担（`after:` 伪元素外扩命中区、键盘方向键可调、focus ring 高亮），列自身不再画 border。选型边界：**版面分栏用 ui/resizable，浮动窗用 FloatingPanel，画布节点用 NodeResizer**（本仓暂只有前者的消费面）。

## 10. 场景预览与项目文件树（2026-12-02 落地；文件树消费面 2026-12-06 收敛为场景清单）

### 10.1 场景预览（embed scenePath 直跑收编）

- **形态 = 运行式收编预览**（已实证可行）：场景选择器选 `.tscn/.scn` → Play → `shell:embed {scenePath}` → main 沿与实机试玩完全相同的窗口绑定链路直跑指定场景并 `--wid` 收编进预览区（可交互）。直跑 = 执行该场景的游戏逻辑与全部 autoload（非沙箱、非静态快照，与实机试玩同级）。headless 静态快照物理不可行（dummy renderer 无纹理实现，实测崩溃）；窗口式离屏出帧（`--write-movie` + `--position -32000,0`）可行留作后续增强。
- **契约**：`EmbedPayload { scenePath? }`（缺省 = 现有实机试玩语义不变）+ `E_GODOT_BAD_SCENE`；preload `embed(payload?)` 透传可选载荷。路径解析单点仍在 session——embed handler 以 `session.projectPath` 组装 `project-scene` target，零新路由。
- **`normalizeSceneArg`（main/godot/launcher.ts，安全边界单点）**：`\`→`/` 归一、剥 `res://`、拒绝绝对路径/盘符/`.`/`..`/空段、扩展名白名单（大小写不敏感；**白名单 SSOT = `shared/ipc.ts` `SCENE_EXTENSIONS`**（`.tscn`/`.scn`）——main 校验与 renderer 场景清单过滤共用同一常量，禁手写同构副本）、**场景文件存在性预检**（缺文件立即 E_GODOT_BAD_SCENE 快速失败，不做 15s 窗口超时的慢失败降级）。场景作位置参数注入 `[--path dir, ...extraArgs, scene, --wid hwnd]`（与选项顺序正交，CLI 实测）。
- **互斥语义与 handleExit 修复**：同窗双入口共用同一 EmbedController（每窗独立 embedder）；renderer 侧 GamePreview 单组件单 phase 状态机（idle/launching/embedded/floating/error）承载双入口（整项目 / 指定场景），机制天然互斥——embed 幂等重入先停旧实例，godot-exit 广播把被顶掉入口的相位拉回 idle。**前置修复**：`handleExit` 对滞后退出（`!wasCurrent`）此前无条件清空 `child/pid/hwnd/mode`，会让新实例的 `release()` 变 no-op 产生孤儿 Godot——现仅 `wasCurrent` 复位状态、滞后退出只广播不复位（单实例 UI 时代无害，重入语义激活后为必要条件）。**renderer 侧配套规则**：GamePreview 对 godot-exit 只按 pid 匹配复位（`startedPid` 回填自 embed 结果；launching 期未回填不复位，由 in-flight invoke 的 embedded/floating/error 终态与 main 侧 15s 窗口超时收敛）——按窗广播的 foreign/stale 退出不得误清相位（实测：滞后退出曾打断新实例 launching，Stop 按钮随相位误回落消失）。

### 10.2 项目文件树（fs:tree + fs watch 实时刷新；消费面 = 场景清单）

- **fs:tree（main/fs/tree.ts）**：按窗路由（`handleWithSender` + `sessionOf`，无载荷恒本窗项目）；受控遍历——条目预算 2000 跨整棵树递减、耗尽即停 + warn（资源上限在遍历中生效，不做先全量后检查）、深度 8 层超限剪枝、跳过点开头条目与 node_modules、目录优先 + 组内按名称排序、**文件入 children**（树服务场景选择入口）、单目录 readdir 失败 warn 跳过不中断、路径手动 POSIX 拼接（`path.join` 结果不直出）。
- **fs:read（main/fs/read.ts，2026-12-03 落地）**：预览用单文件受控读取，`{path}` = 树给出的项目内 POSIX 相对路径；路径监禁单点（拒绝绝对路径/反斜杠/空段/`.`/`..` 段，resolve 后验前缀防符号链接出根）；**扩展名白名单**——图片集（png/jpg/jpeg/webp/gif/bmp/svg → base64 dataUrl，svg 以图片模式加载脚本不执行）与文本集（gd/gdshader/tscn/tres/godot/import/uid/cfg/ini/txt/md/json/yml/toml/xml/html/css/csv/log/cs/py/js/ts 等），其余一律 `E_FS_UNSUPPORTED`（fail-fast 不做内容猜测）；文本前 8KB 嗅探 NUL 拒二进制伪装；**资源上限在读取前生效**——先 stat 拿确切 size（图片 20MB 超限 `E_FS_TOO_LARGE` 钳制后才 readFileSync；文本只 `open+read` 前 512KB 字节，超限 `truncated:true` 不整文件读入）；错误码全集 `E_FS_BAD_PATH / E_FS_NOT_FOUND / E_FS_UNSUPPORTED / E_FS_TOO_LARGE / E_FS_READ_FAILED`（契约 shared/ipc.ts，载荷守卫 `isFsReadPayload`）。**消费面现状（2026-12-06）**：文件预览 UI 随 FileManager 一并废止 → `fs:read` 暂无 renderer 消费方，机制与契约留盘备用（复原预览只需接回 `fs:read` 调用点，无需改动 main 侧）。
- **fs watch（main/fs/watch.ts）**：每会话懒建 `fs.watch(root, {recursive: true})`（Windows 原生 ReadDirectoryChangesW，零新依赖），会话 dispose 关闭；忽略规则与 fs:tree 跳过规则同源（点开头/node_modules 不触发——Godot 编辑器空闲期对 `.godot` 的持续写入不得造成无效重载）；缓冲溢出的空 filename 按「已变更」放行自愈；合并 = trailing 防抖 500ms + maxWait 2s（纯函数合并器，防持续写入无限推迟），触发后经 `fs:events` 按窗推送 `{type:'fs-changed'}`；renderer 收到即重调 fs:tree（现消费面 = 场景清单重载）；watcher 创建失败/error 仅 warn 降级（清单冻结，头部手动刷新按钮兜底），不自动重试。
- **renderer（GamePreview.vue，2026-12-06）**：右列 = 实机预览面板（宽度由 workspace 三栏 Panel 控制，定宽 400px 已退役）：头部「场景选择器（Select）+ 清单刷新 + Play/Stop」；**场景清单 = fs:tree 派生**（`composables/useProjectScenes.ts`：遍历树 → `isScenePath` 过滤 → 按路径排序），扩展名白名单与 main 侧 `normalizeSceneArg` 同源（`shared/ipc.ts` `SCENE_EXTENSIONS`）；**Play 语义 = 跑当前选中场景**（选中 → `embed({scenePath})`；未选 = 整项目 `embed()`），「整项目」为选择器哨兵项（SelectItem 禁空串，场景路径恒 POSIX 相对路径不会与哨兵冲突）；选中场景从磁盘消失 → 自动回落整项目（Play 语义不悬空）；清单随 `fs:events` 实时刷新，装载失败以 `code: message` 结构化展示不吞；收编态 = 整列让给实机 stage（`useStageFollow` 帧采样上报矩形），卸载自动 release 防孤儿窗口。
- **ui/select 使用约束（2026-12-06 实测坑）**：Select 触发器**必须渲染 `SelectValue`**——`SelectContent` 默认 `position="item-aligned"`，其定位函数只在 `valueElement`（由 `SelectValue` mount 时注册）存在时执行；用自绘 `span` 直接放文本会让定位短路，下拉挂在视口左下角（表现 = 「点了没反应/没有弹出下拉」）。选中态文案由 `SelectValue` 从选项注册表回显——reka 在**关闭态**把选项渲染进 DocumentFragment（`SelectContent` 的 CollectionSlot 分支），故首次展开前文案即正确。存量收敛：连接器厂商选择器（ConnectorsPanel）、MCP 类型选择器（McpPanel）同修复（原均为自绘 span）。回归面 = `scripts/scene-preview-smoke.mjs` 的「下拉定位在触发器附近」断言。
