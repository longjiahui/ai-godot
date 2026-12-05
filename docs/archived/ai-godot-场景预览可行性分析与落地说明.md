# ai-godot 场景预览 · 可行性分析与落地说明

> 产出日期：2026-12-02。基于 main@2885320 代码现状重勘（同日早些时候的 manager/workspace 重构已纳入）。
> 本文是给实现 agent 的完整交接文档：结论有实证、设计有接线图、落地有步骤与验收。
> 探索过程中的 PoC 代码已按要求全部撤除（分支/worktree 已删），本文 + 仓库现状是实现所需的全部输入。
>
> **落地变更（2026-12-06）**：机制层（`embed {scenePath}` + `fs:tree` + fs watch）按本文落地且仍然为真；
> **入口形态已改**：文件管理器面板（`FileManager.vue`）整体废止并物理删除，右列回到 `GamePreview.vue`
> ——实机预览头部加「场景选择器」（Select，列出项目内全部场景文件），**Play = 跑当前选中场景**（未选 = 整项目）。
> §4.4 / §4.5 / §5-6 / 附录 A 已按该形态改写（可行性实证与风险结论未变）。

---

## 0. 结论速览

| 路线 | 判决 | 依据 |
|---|---|---|
| **运行式场景预览**（Godot 直跑指定 `.tscn` + 官方 `--wid` 收编进壳） | ✅ **可行，推荐落地** | CLI 直跑指定场景 exit=0 实证；`--wid` 作用于窗口创建层、与跑什么场景正交；收编/跟随/降级/释放机制全部复用现状，零新风险 |
| 静态快照 · headless | ❌ 物理不可行 | `--headless --write-movie` 崩溃：dummy renderer `texture_2d_get` null（印证 PLAN「headless 无渲染是物理事实」） |
| 静态快照 · 窗口式离屏出帧 | ⚠️ 可行，暂不做 | `--write-movie` + `--position -32000,0` 可产出真实渲染帧（~237KB/帧 @1600×960），但每张 2~3s 离屏进程开销且需帧文件回传管线；留作后续增强 |

**推荐落地方案一句话**：`shell:embed` 载荷增加可选 `scenePath`，main 用与现有 embed 完全相同的窗口绑定链路直跑指定场景并收编；新增 `fs:tree` IPC 让 workspace 内拿到本窗项目真实文件树；**（2026-12-06 实际形态）** 入口 = `GamePreview.vue` 头部场景选择器（fs:tree 派生清单），不再有文件管理器面板。

---

## 1. 目标与已拍板决策

- **需求**：在壳内预览 Godot 场景（`.tscn`）。
- **已拍板（2026-12-02）**：
  1. 预览形态 = **运行式收编预览**（点选场景 → Godot 实跑该场景并 `--wid` 收编进壳内预览区，可交互；不追求「不跑游戏逻辑」的静态快照）。
  2. 入口 = ~~**挂回 FileManager**（左文件树选 `.tscn`，右预览区内嵌实跑画面）~~ → **（2026-12-06 改）场景选择器**：右列 `GamePreview.vue` 头部 Select 列出项目内全部场景文件，Play = 跑选中场景；文件管理器面板废止（fs 机制留盘备用）。
- **边界**：本会话只产出本文档，不落任何代码；实现 agent 按第 5 节步骤落地。

## 2. 现状接线地图（main@2885320，实现前请以此为准）

探索期间仓库刚完成 manager/workspace 重构，以下是与场景预览直接相关的现状（动手前先读这些文件确认无漂移）：

- **双页架构**：首窗 = launcher/manager 页（`launcher/LauncherPage.vue`，项目发现/CRUD/启动）；点「打开项目」→ `app:launch-project {path}` → main `CompanionRegistry.launch()` 启动项目配套（gateway + editor 常驻）并开 workspace 窗（`createWindow('workspace', { projectId })`，URL 带 `?projectId=`）。**workspace 窗恒绑定本项目**：会话/对话/实机/文件树全部以「本窗项目」为准，不存在窗内切换项目。
- **窗口 → 项目解析（复用点）**：workspace 级 IPC 一律走 `handleWithSender` + `sessionOf(event)`（`main/index.ts`）：`BrowserWindow.fromWebContents(event.sender)` → `companion.byWindow(win)` → session。session 持有 `{ projectId, projectPath, chat, embedder, gate }`，embed 现在就是 `sessionOf(event)` → `session.ensureEmbed()` → `embedder.embed(session.playTarget)`。**场景预览沿同一解析**，零新增路由概念。
- **收编机制（PLAN §M0，勿改）**：官方 `--wid <hwnd>`——Godot 进程自己把窗口 parent 到 Electron 主窗 HWND；壳侧只 `waitForWindow(pid, ownerHwnd)` 等窗口 + `useStageFollow` 帧采样上报矩形 → RectScheduler（worker 线程 SetWindowPos）跟随；失败 = floating 降级（Godot 浮窗继续跑）；`godot-exit` 事件回 idle；组件卸载自动 `release()`；**embed 幂等（重入先停旧实例）**。
- **每窗独立 embedder**：`session.ensureEmbed()` 按 workspace 窗各持一套 embedder/gate——场景预览与 GamePreview 同窗共用同一收编槽（见 §4.5 互斥语义）。
- **项目注册表 = 文件系统**：`<项目>/.anfogame/project.json`（`main/projects/registry.ts`），shell 已不依赖 gateway 项目注册表（gateway 现在只承担 chat/agent 与编辑器配套）。
- **renderer**：`lib/shell.ts` 提供 `callShell`/`ShellError`（信封解包信任边界单点）；`stage/useStageFollow` 是矩形跟随唯一使用面；`composables/useFileManager.ts` + `components/FileManager.vue` + `file-manager/FileTreeItem.vue` **在盘未挂载**（仍是 mock 树，注释里引用的项目概念已过时）；右列现由 `GamePreview.vue` 占位（Play/Stop + phase 状态机 idle/launching/embedded/floating/error + godot-exit 事件）。
- **契约 SSOT**：`apps/shell/src/shared/ipc.ts` 三端共享（main/preload/renderer 直接 import，零运行时依赖）；`preload/index.d.ts` 经 `ShellApi = typeof api` 全局暴露 `window.shell`；dialogs 由 `@anfo/vite-dialogs-plugin` 生成 `dialogs.d.ts`（dev/build 重生成，随库提交）。

## 3. 可行性实证（命令级，均已在本机跑通；Godot = `tools/godot/Godot_v4.7.2-stable_win64.exe`，4.7.2-stable）

```powershell
# ① 指定场景直跑：exit=0，场景正常加载渲染（demo 项目任意 .tscn 均可）
& tools\godot\Godot_v4.7.2-stable_win64.exe --path tools\demos\platformer res://level/level.tscn --quit-after 10

# ② headless 出图：崩溃（dummy renderer 无纹理实现）
& tools\godot\Godot_v4.7.2-stable_win64.exe --headless --path tools\demos\platformer res://level/level.tscn `
    --write-movie frame.png --quit-after 5
#   → ERROR: Parameter "t" is null. at texture_2d_get (servers/rendering/dummy/storage/texture_storage.h:110)
#   → CrashHandlerException: signal 11

# ③ 窗口式离屏出帧：成功，产出真实渲染帧
& tools\godot\Godot_v4.7.2-stable_win64.exe --path tools\demos\platformer res://level/level.tscn `
    --write-movie frame.png --quit-after 5 --position -32000,0
#   → "Done recording movie"；frame00000000..04.png（各 ~235–240KB）+ frame.wav，1600×960@60FPS
```

CLI 能力确认（`--help` 实测）：`--quit-after <int>`、`--write-movie <file>`、`--position <X,Y>`、`--wid <window_id>`（Request parented to window）全支持。**`--wid` 与「跑哪个场景」互不影响**：前者是窗口创建期行为，后者是场景位置参数（`godot --path <dir> [--wid N] [scene.tscn]` 任意顺序可解析）。

隔离 PoC 已实证端到端链路（PoC 代码已按需求撤除，结论保留）：直跑指定场景 + `--wid` 收编 → main 日志 `godot launched {pid} → embedded {hwnd} → stop → exited` 全链 ~2 秒，收编/跟随/释放全部复用现有机制零改动。

## 4. 推荐方案设计

### 4.1 契约增量（`apps/shell/src/shared/ipc.ts`，三端 SSOT）

```ts
// IPC 常量新增一条
fsTree: 'fs:tree',   // invoke：读取本窗项目的文件树（受控遍历）；无载荷（按 sender 窗口绑定解析）

// ErrorCode 新增
GodotBadScene: 'E_GODOT_BAD_SCENE',   // 场景启动参数非法（越界/绝对路径/非场景扩展名）

// embed 载荷：现状是 Record<string, never>（无参）→ 改为判别可选载荷
export interface EmbedPayload {
  /** 项目内相对路径（POSIX 分隔符，可带 res:// 前缀）；缺省 = 实机试玩（现有语义不变） */
  scenePath?: string
}
export function isEmbedPayload(v: unknown): v is EmbedPayload {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object') return false
  const s = (v as Record<string, unknown>)['scenePath']
  return s === undefined || (typeof s === 'string' && s !== '')
}

// 文件树节点（IPC 契约 SSOT；renderer 的 FileNode 必须是本类型别名，禁止手写同构模型）
export interface FsNode {
  name: string
  /** 项目内相对路径（POSIX 分隔符） */
  path: string
  type: 'file' | 'dir'
  children?: FsNode[]
}
```

注意：`preload` 里 `embed` 现在是无参调用（`ipcRenderer.invoke(IPC.embed, {})`），改为透传可选载荷即可。

### 4.2 main 增量

**a) `normalizeSceneArg`（`main/godot/launcher.ts`，安全边界单点）**——规则（全部满足才通过，否则抛 `ServiceError(E_GODOT_BAD_SCENE)`）：

1. `\` 归一为 `/`；有 `res://` 前缀则剥离；
2. 结果非空、不以 `/` 开头、不匹配盘符 `^[a-zA-Z]:`（拒绝绝对路径）；
3. 按 `/` 分段后每段非空且不是 `.`/`..`（拒绝越界与空段）；
4. 扩展名白名单 `.tscn` / `.scn`；
5. 返回规范化后的 POSIX 相对路径作为 **Godot 位置参数**追加到 spawn 参数（`['--path', projectDir, ...extraArgs, scenePath, '--wid', hwnd?]`，位置参数与选项任意顺序均可解析）。

`GodotLaunchOptions` 增加 `scenePath?: string`，共用现有 spawn 内核（日志/管道/windowsHide 语义不变）。

**b) `PlayTarget` 增臂（`main/win32/embed.ts`）**：

```ts
export type PlayTarget =
  | { kind: 'demo' }                                   // 若现状仍保留
  | { kind: 'project'; projectPath: string }           // 现有实机试玩
  | { kind: 'project-scene'; projectPath: string; scenePath: string }  // 场景预览
```

`EmbedController` 本身对 target 不可知（只透传给 launch 闭包），无需改动；`session.playTarget` 所在的 companion 会话侧增加场景变体的构造（或让 embed handler 直接以 `session` 的 projectPath + 载荷 scenePath 组装 target——二选一，保持「路径解析单点在 companion/session」的现状原则）。

**c) embed handler（`main/index.ts` 现有 `handleWithSender(IPC.embed, …)`）**：`isEmbedPayload` 通过后，`payload.scenePath !== undefined` → 组装 `project-scene` target（projectPath 取自 `sessionOf(event)`），否则走现有 `session.playTarget`。**不做任何新路由**。

**d) `fs:tree` 服务（新文件，建议 `main/fs/tree.ts`）+ handler**：

- handler 按窗口路由惯例：`handleWithSender(IPC.fsTree, (_payload, event) => readProjectTree(sessionOf(event).projectPath))`。
- `readProjectTree(root: string): FsNode[]`（返回顶层节点数组）规格：
  - **资源上限在遍历中生效**：全局条目预算 `TREE_MAX_ENTRIES = 2000`（跨整棵树递减，耗尽即停并 `logger.warn` 截断）、`TREE_MAX_DEPTH = 8`（根层 = 1，超深直接剪枝）——不做先全量后检查；
  - 跳过 `.godot` / `.git` / `node_modules` 目录与一切点开头条目；
  - 目录优先、组内按名称排序；目录递归，文件只计数不入 children；
  - 单目录 `readdirSync` 失败仅 `logger.warn` 跳过该目录（并发改动/权限容错），不中断整棵树；
  - path 一律 POSIX 分隔符（手动 `/` 拼接，不用 `path.join` 结果直出）。
- 配套单测（`apps/shell/tests/tree.test.ts`，vitest，node 环境，临时目录夹具跑完必清理）：过滤/排序/POSIX 路径断言 + 深度上限内保留/超限截断断言。

### 4.3 preload 增量（`preload/index.ts`）

```ts
embed: (payload?: EmbedPayload) => ipcRenderer.invoke(IPC.embed, payload ?? {}),   // 透传可选载荷
fsTree: (): Promise<Envelope<FsNode[]>> => ipcRenderer.invoke(IPC.fsTree),
```

`window.shell` 类型经 `ShellApi = typeof api` 自动同步，renderer 无需额外声明。

### 4.4 renderer：场景选择器（实际落地形态，2026-12-06）

- **`App.vue`**：右列 `<GamePreview />`（面板 id `preview`）；文件管理器面板整体废止并物理删除（`FileManager.vue` / `file-manager/FileTreeItem.vue` / `composables/useFileManager.ts`）。左列会话侧栏与舞台（agent chat）不变。
- **`composables/useProjectScenes.ts`（新）**：场景清单数据面 = `callShell(window.shell.fsTree())` → 遍历树 → `isScenePath` 过滤（白名单 SSOT = `shared/ipc.ts` `SCENE_EXTENSIONS`）→ 按路径排序；返回 `ProjectScene { path, name }`。
- **`GamePreview.vue`（改造）**：
  - 头部 = 场景选择器（shadcn `ui/select`）+ 清单刷新按钮 + Play/Stop 互斥 toggle；「整项目」为哨兵项（SelectItem 禁空串）；
  - **Play 语义 = 跑当前选中场景**（选中 → `window.shell.embed({ scenePath })`；未选 → `window.shell.embed()` 跑整项目）；选中场景被删除 → 自动回落整项目；
  - 场景清单随 `fs:events` 实时刷新；watch 失效时用刷新按钮手动兜底（main 侧 watch 创建失败仅 warn 降级）；
  - **phase 状态机**（idle/launching/embedded/floating/error；`onShellEvent` 的 `godot-exit` **按 pid 匹配**回 idle；`onBeforeUnmount` 且播放中自动 `release()` 防孤儿窗口）；`useStageFollow(el, report => window.shell.setStageRect(report))` 挂在播放态的 stage div 上；
  - **播放态布局**：整列让给收编 stage（收编窗口需要尽量大的矩形），Stop 后恢复；
  - 场景清单装载失败 → `code: message` 结构化展示不吞。
- **UI 规范**：沿用仓库约定（4px 网格、chrome 层 `px-3`、Lyra 令牌、无角色标签、空态无容器；Play 主色实心 / Stop destructive 描边）。

### 4.5 与 GamePreview 的互斥语义（已收敛为单组件）

同一 workspace 窗的实机预览**只有 GamePreview 一个收编入口**（整项目与指定场景两个入口共用同一组件的 phase 状态机与同一 embedder），机制上天然互斥——embed 幂等，重入先停旧实例，因此不会出现双 Godot 实例。最小实现：不做跨组件状态联动，靠机制幂等兜底；若后续要更精细的「全局播放态徽标」，再把播放态上移到 `useWorkspace`/companion 会话层，本次不做。

## 5. 落地步骤（按序执行，每步含验收）

1. **契约先行**：`shared/ipc.ts` 增 `EmbedPayload`/`FsNode`/`fsTree`/`E_GODOT_BAD_SCENE` + 守卫。验收：`pnpm -C apps/shell typecheck` 全绿（preload/renderer 因 ShellApi 自动获得新面）。
2. **launcher 校验 + 参数化**：`normalizeSceneArg` + `GodotLaunchOptions.scenePath` + `PlayTarget` 增臂。验收：typecheck 绿；为 `normalizeSceneArg` 写纯函数单测（合法 res:// 相对路径、`.scn`、绝对路径、`..` 越界、非法扩展名各断言）。
3. **fs:tree 服务 + 单测**：按 §4.2-d 规格。验收：`pnpm -C apps/shell test` 全绿（新增夹具测试；vitest include 是 `tests/**/*.test.ts`）。
4. **main 接线**：embed handler 场景分支 + `handleWithSender(IPC.fsTree, …)`。验收：typecheck 绿。
5. **preload 透传**：embed 载荷 + fsTree。验收：typecheck 绿（node/web 两个 tsconfig 都过）。
6. **renderer**：~~useFileManager 重写（真实装载）→ FileManager.vue 状态机与布局 → App.vue 挂回交换~~ → **（2026-12-06 改）** `useProjectScenes.ts` 场景清单 + `GamePreview.vue` 场景选择器与 Play 语义 + App.vue 右列回归 GamePreview（文件管理器面板物理删除）。验收：`pnpm -C apps/shell typecheck`（vue-tsc）全绿。
7. **活体验证**（§6）。
8. **文档同步**：`docs/specs/DESIGN.md` 增「场景预览」机制小节（机制/取舍/互斥语义），随代码同一提交（Conventional Commits，如 `feat(shell): 场景预览——fs:tree 文件树 + embed scenePath 直跑指定场景收编预览`）。**不 push、不合 main，交用户审。**

## 6. 验证方案

- **静态**：`pnpm -C apps/shell typecheck && pnpm -C apps/shell test`（一条命令覆盖 node/web 两套 tsconfig + vitest）。
- **活体验证（真实 UI 流，不需要任何 DB/端口 hack——项目注册表已是文件系统）**：
  1. `pnpm -C apps/shell dev` 起壳（launcher 页）；用「三模式创建」造一个 minimal-2d 模板项目（或登记现有项目）→ 打开 workspace 窗；
  2. 手动验收：右列头部场景选择器展开可见真实场景（scenes/main.tscn 等）→ 选 `scenes/main.tscn` → Play → 出现「启动中」→ Godot 画面收编进预览区（黑底 stage 被真实画面替代，无 floating 降级文案）→ Stop 回落 idle；再验「整项目」项 → Play 的整项目语义；
  3. 自动化（可选，推荐）：`ANFOGAME_CDP_PORT=<随机空闲端口>` 开 CDP，Node 原生 WebSocket 连 `/json/list` 页面 target，`Runtime.evaluate` 轮询 DOM 断言（挂载 → 展开选择器见 `scenes/main.tscn` 选项 → 选中后触发器回显 → 点击 Play 后播放态文本 + 无 floating 文案 → Stop 后 `preview-play` 回归）。仓库既有 `scripts/smoke-lib.mjs` 可复用（`createCdp/waitFor/killTree/pickCdpPort`）；reka Select 触发器靠 **pointerdown** 打开（click 不开）、选项靠虚拟 click 选中——见 `scripts/scene-preview-smoke.mjs` 现有写法。
- **已知坑（实测教训，直接绕开）**：
  - CDP `Page.captureScreenshot` **拍不到收编的 Godot 画面**（原生子窗口不在 Chromium 合成器里）；OS 级截窗（SetForegroundWindow + CopyFromScreen）会**抢占用户前台并拍到其上无关窗口**——验收以 DOM 断言 + main 日志（`godot launched/embedded/stop/exited`）为准，不要做抢前台截屏；
  - 若确需 PowerShell 截窗脚本：PS 5.1 对非终止性错误照旧 exit 0（须 `$ErrorActionPreference='Stop'` + 显式 `exit 0` + 驱动侧校验产物存在）；BOM-less `.ps1` 内中文注释按 ANSI 误读可吞换行破坏解析（脚本保持纯 ASCII）；`param()` 块漏写则变量全 null；node spawn 下 `pwsh` 可能 ENOENT，用 `powershell.exe`；
  - workspace 窗刷新/重载后：companion 状态有 `appCompanionStatusOf()` 重播；embed 会话在 main 侧存活，renderer 只需重挂 stage div（useStageFollow 重挂即恢复跟随）。

## 7. 风险与边界

- **场景直跑 = 执行该场景的游戏逻辑与全部 autoload**：预览不是「安全沙箱」，与 GamePreview 实机试玩同级；文案如实标注「实机运行该场景」。
- **收编实例全局语义**：同窗互斥由 embed 幂等保证（§4.5）；跨窗各自独立（每窗一套 embedder）。
- **`.godot/` 缓存写入**：直跑会在项目目录写编辑器缓存（与实机试玩/编辑器同行为），fs:tree 跳过它即可，无需处理。
- **路径监禁**：scenePath 经 `normalizeSceneArg` 锁死在项目内；fs:tree 只读根目录子树，不越界。
- **大项目**：fs:tree 有预算/深度双上限，超限截断有 warn 痕迹；**（2026-12-06）**树仅派生场景清单（不做全量文件管理器语义），超限时场景清单可能不全——超限 warn 只在 main 日志可见。
- **非 `.tscn/.scn` 预览**（脚本/图片/音频）超出本次范围：**（2026-12-06）文件预览 UI 已整体移除**（`fs:read` 机制留盘备用，见 specs/DESIGN.md §10.2），workspace 不再有文件预览面。

## 8. 后续可选增强（本次不做）

- **静态快照预览**（不跑游戏逻辑）：离屏窗口式 `--write-movie` 路线已实证可行（`--position -32000,0` + `--quit-after`，产出 PNG 序列）；需要「离屏渲染进程生命周期管理 + 帧文件回传 renderer」管线，成本明显高于运行式，建议先上运行式再评估。
- **编辑器联动**：配套 editor 已常驻（`readiness` 机制），后续可做「在编辑器中打开场景」入口，与收编预览互补。

## 附录 A：改动文件清单（实现 agent 的 diff 范围）

| 文件 | 改动 |
|---|---|
| `apps/shell/src/shared/ipc.ts` | +`fsTree` 通道、+`EmbedPayload{scenePath?}`、+`FsNode`、+`E_GODOT_BAD_SCENE`、守卫更新；**（2026-12-06）**+`SCENE_EXTENSIONS` / `isScenePath`（场景扩展名单一 SSOT，main 校验与 renderer 清单过滤共用） |
| `apps/shell/src/main/godot/launcher.ts` | +`normalizeSceneArg`、+`GodotLaunchOptions.scenePath` 位置参数注入；**（2026-12-06）**扩展名白名单改引 shared `SCENE_EXTENSIONS`（去本地副本） |
| `apps/shell/src/main/win32/embed.ts` | `PlayTarget` +`project-scene` 臂（控制器本体零改动） |
| `apps/shell/src/main/fs/tree.ts`（新） | 受控遍历服务 |
| `apps/shell/src/main/companion/*`（session 构造处） | project-scene target 组装（路径解析沿用 session 单点） |
| `apps/shell/src/main/index.ts` | embed handler 场景分支 + `handleWithSender(IPC.fsTree, …)` |
| `apps/shell/src/preload/index.ts` | embed 透传可选载荷 + `fsTree()` |
| ~~`apps/shell/src/renderer/src/composables/useFileManager.ts`~~ | **（2026-12-06）已废止并物理删除**（文件树消费面收敛为场景清单） |
| ~~`apps/shell/src/renderer/src/components/FileManager.vue`~~ | **（2026-12-06）已废止并物理删除** |
| `apps/shell/src/renderer/src/composables/useProjectScenes.ts`（新，2026-12-06） | 场景清单数据面：fs:tree 遍历 + `isScenePath` 过滤 + 排序 |
| `apps/shell/src/renderer/src/components/GamePreview.vue` | **（2026-12-06）**场景选择器 + Play 跑选中场景 + 清单刷新（fs:events） |
| `apps/shell/src/renderer/src/App.vue` | 右列 GamePreview（**2026-12-06**：文件管理器面板删除后回归，面板 id = `preview`） |
| `apps/shell/tests/tree.test.ts`（新） | fs:tree 单测 |
| `docs/specs/DESIGN.md` | 场景预览机制小节（随代码同提交；**2026-12-06** 同步入口形态与消费面收缩） |
