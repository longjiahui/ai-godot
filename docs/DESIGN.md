# anfogame · DESIGN

> 机制与取舍的单一事实来源。只写「仍然为真的机制与取舍」，过程性内容不记录。
> 纲领与里程碑见 [PLAN.md](../PLAN.md)。

## 1. 仓库布局（M0 现状）

```
apps/shell          Electron 壳（electron-vite + Vue 3 + TS，M0 唯一应用）
  src/main          主进程：窗口、Win32 收编、Godot 进程管理
  src/preload       contextBridge API（契约全部来自 src/shared）
  src/renderer      Vue 界面：占位舞台 + 状态面板
  src/shared/ipc.ts IPC 通道与载荷的唯一契约（三端共享，零运行时依赖）
  tests             vitest 纯函数单测
scripts/            仓库辅助脚本（verify-embed.ps1 实机验收）
tools/              本地工具（gitignore，不入库）
  godot/            stock Godot 二进制（4.7.2-stable，直用未 vendored）
  demos/platformer  官方 godot-demo-projects 2d/platformer
docs/               本文档与领域文档（clineSDK.md：Cline SDK 集成的选型与机制；assistant-ui/vue.md：chat UI assistant-ui Vue 绑定的选型与机制）
```

M1 将新增 `apps/gateway`；godot-ai vendored（版本锁定 + 哈希校验）也是 M1 事项，M0 用 stock 二进制直跑官方 demo。

## 2. 壳骨架

- 构建：electron-vite 6（main/preload/renderer 三段），主进程/preload 输出 CJS，renderer Vite + Vue。
- 类型：`tsconfig.node.json`（main/preload/shared/tests，Node 类型）与 `tsconfig.web.json`（renderer，DOM 类型）隔离；`src/preload/index.d.ts` 声明 `window.shell` 全局类型。
- 安全默认：contextIsolation 开、nodeIntegration 关、sandbox 开、`zoomFactor: 1` 固定（收编坐标换算依赖 CSS px == DIP）。
- 响应信封：IPC invoke 一律返回 `{ c, data }`（c=0 正常）；业务错误主进程抛 `ServiceError`，由 `handle()` 包装层统一映射为 `{ c: <错误码>, data: null, message }`；非业务错误原样 rethrow。renderer 按 `ErrorCode` 结构化分流，不匹配 message 文案。

## 3. IPC 契约（src/shared/ipc.ts）

| 通道 | 方向 | 语义 |
|---|---|---|
| `shell:embed` | renderer → main (invoke) | 启动 Godot demo 并收编窗口，返回 `EmbedResult` |
| `shell:release` | renderer → main (invoke) | 解除收编并按 PID 终止 Godot |
| `shell:stage-rect` | renderer → main (send) | 占位 div 矩形（DIP，相对内容区），ResizeObserver 驱动 |
| `shell:events` | main → renderer (send) | `embedded` / `floating` / `godot-exit` 生命周期事件 |

错误码：`E_GODOT_SPAWN_FAILED` / `E_GODOT_WINDOW_TIMEOUT` / `E_EMBED_FAILED`（收编失败兜底归类）/ `E_NOT_EMBEDDED`。（`E_WIN32_FAILED` 随 SetParent 样式手术方案一并移除——壳侧已不做任何外部样式手术。）

## 4. 窗口收编机制（M0 核心）

### 4.1 官方 `--wid` 机制（唯一收编路径）

收编走 Godot 官方参数 `--wid <hwnd>`（编辑器内嵌游戏 Editor Embed Game 的同款机制，4.4+）：
spawn 时传入 Electron 主窗口 HWND（十进制），**游戏进程知情配合**，自己把主窗口创建为壳窗口的 **owned 顶层窗口**（源码 `DisplayServerWindows::_create_window`：`owner_hwnd = p_parent_hwnd` 传入 `CreateWindowExW`，非 WS_CHILD）：

- 样式（`_get_window_style`，embed 分支）：`WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS`，无边框、无 `WS_EX_APPWINDOW`——任务栏与 Alt-Tab 无独立条目；
- **`owner`（GW_OWNER）= 壳窗口**：owned 窗口天然不进任务栏，跟随壳的最小化/销毁语义；
- Godot 创建窗口后**主动 `AttachThreadInput(..., FALSE)` 解除与父窗口的输入队列 attach**（源码注释：防止移动/缩放主窗口时的输入滞后），焦点与输入完全是独立顶层窗口语义，键鼠原生直达。

壳侧职责收缩为三件事，不做任何外部样式手术与 SetParent：

1. **等待**：EnumWindows 轮询（150ms 间隔，15s 上限）pid 匹配 + 可见 + `GW_OWNER == 壳 HWND` 的窗口（谓词 `isTargetWindow` 纯函数单测锁定）；超时抛 `E_GODOT_WINDOW_TIMEOUT`；
2. **放置**：owned 窗口的 `SetWindowPos` 用**屏幕物理坐标** =（壳内容区屏幕 DIP 原点 + 占位 div DIP 矩形）× 显示器 scaleFactor；壳 `resize`/`move` 时重放（跨显示器 DPI 变化在此收敛）；
3. **复位**：Godot 进程任何原因退出（游戏内退出/崩溃）→ `exit` 事件 → 状态复位 + 事件通知 renderer。

renderer 侧 `EmbedStage` 用 ResizeObserver 持续上报占位 div 的 `getBoundingClientRect()`（CSS px == DIP）；壳与 renderer 双侧都有 16px 最小尺寸下限，防止把游戏窗口压成 0×0。

### 4.2 为什么必须用官方机制（教训，继承自 M0 实测）

**外部进程强改样式 + `SetParent`（非知情收编）实测失败**：Godot 渲染器对收编毫不知情，表现为窗口黑屏（渲染循环在跑、音频继续，但主线程阻塞、`IsHungAppWindow` 恒真、任何渲染器都复现）。根因层：非知情 reparent 引发输入队列 attach 与渲染呈现路径断裂。这正是 PLAN 灵魂机制 1「直用优先，永不 fork」的佐证——官方怎么收编，我们就怎么收编。

### 4.3 失败预案（PLAN M0）

收编失败（窗口超时等）时 Godot 进程**不杀**，保持官方原生浮动窗口可玩，`EmbedResult.mode='floating'` + 原因码回传 renderer 展示。不回退帧流。

### 4.4 取舍与边界

- **进程管理（R6）**：只按 spawn 返回的显式 PID `child.kill()`（Windows 即 TerminateProcess；Godot 直启无子进程树）。主窗口 `closed` 时 `dispose()` 兜底，不留孤儿 Godot。
- **FFI 出口**：koffi 是唯一 Win32 FFI 出口（`src/main/win32/user32.ts`），业务代码不接触原生签名。koffi `register(fn, koffi.pointer(proto))` 注册 EnumWindows 回调（type 参数必须是回调指针类型）。
- **路径解析**：dev 下 `app.getAppPath()` = `apps/shell`，仓库根 = `../..`；`ANFOGAME_GODOT_EXE` / `ANFOGAME_DEMO_DIR` / `ANFOGAME_GODOT_ARGS` 可覆盖（`env || default`，空串视为未设置）。打包形态（asar）不支持，M0 明确 dev-only。
- **平台**：Win32 only（koffi 加载 user32 在模块加载期即 fail-fast）；窗口模型与 provider 均留抽象层。
- **已知观察**：`IsHungAppWindow` 对正常运行的 --wid Godot 窗口可能恒报 true（Godot 失焦时的消息等待模式所致），不作为健康判据；健康以「进程存活 + CPU 活跃 + 用户可见画面」为准。

## 5. 验证

- 静态与单测一条命令：`pnpm verify`（= build + typecheck + test）。纯函数（样式常量表、坐标换算、窗口过滤谓词）有 vitest 单测；FFI 与收编本体靠实机验收。
- 实机验收（M0 决策门）：壳内实机试玩、键盘鼠标原生直达、任务栏无独立窗。M0 实测结论：画面进壳 ✓、用户可操作 ✓、owned 窗口 + 无 APPWINDOW 程序化断言 ✓。
- `scripts/verify-embed.ps1`：Win32 结构断言与窗口级截图辅助（PrintWindow 对 GL/Vulkan 交换链窗口截不到内容，勿以其黑屏判断渲染故障）。
- 测试不产生任何真实费用请求；Godot/demo 均为本地免费资源。

## 6. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `ANFOGAME_GODOT_EXE` | `tools/godot/Godot_v4.7.2-stable_win64.exe` | stock Godot 二进制路径 |
| `ANFOGAME_DEMO_DIR` | `tools/demos/platformer` | demo 项目目录（须含 project.godot） |
| `ANFOGAME_GODOT_ARGS` | （空） | 附加命令行参数，空格分隔（如渲染器切换 `--rendering-method forward_plus --rendering-driver vulkan`） |
| `ANFOGAME_LOG_LEVEL` | `info` | 主进程日志等级 debug/info/warn/error |
