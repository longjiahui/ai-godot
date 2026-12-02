# anfogame · PLAN

> 2026-12-01 立项，经多轮需求澄清收敛而成。
> 仓库目录 `ai-godot`，产品名沿用 **anfogame**。
> 机制与教训继承自前代 `godot-ai-engine`（见其 `docs/SOUL.md`）；**代码全新从零**，不搬运旧仓库任何代码与模板。
> 本文是纲领与事实来源索引：目标、灵魂机制、架构、里程碑与决策门、边界、风险。细节设计后续另立 `DESIGN.md` / `TOOLS.md`，不在本文膨胀。

## 1. 目标

**一句话：把「现成的 Godot」变成「agent 一等公民、双驾驶者平等驱动的游戏生成工具」——不 fork 引擎、不重写上游操作层，自研只做增量层。**

两个一等驾驶者，**地位同等**：

- **外部编码 agent**（Claude Code / Codex / DSH 等）经聚合 MCP 驱动；审批/监督由外部 agent 自身机制自理；
- **壳内 chat agent**（Cline SDK Agent 运行时，provider 抽象由 `@cline/llms` 承担，直连 MiniMax CN，选型与机制见 [clineSDK.md](docs/specs/clineSDK.md)）在壳内直接驱动工具。

v1 验收目标（只规划到 M3，需求随后续使用调整）：

| 目标 | 内容 | 验收门 |
|---|---|---|
| G1 预览 | 壳内实机试玩：原生窗口收编，输入真实直达，任务栏无独立窗 | M0 |
| G2 生成 | agent 经工具面**分阶段**产出可运行、可玩、测试通过的 2D 游戏（不承诺一句 prompt 零人工） | M1/M2 |
| G3 项目实体 | 工作项目是一等实体：路径属性 + 关联 sessions + 工具调用记账 | M1 |
| G4 双驾驶闭环 | 外部 agent 与壳内 chat 两条路径都能从建项目走到试玩 | M2/M3 |

设计原则（非验收门）：**跟随上游**——升级 Godot / godot-ai = 换二进制或依赖版本，不维护 fork。

## 2. 灵魂机制（5 条）

1. **直用优先，永不 fork**——官方 Godot 二进制 + godot-ai（MIT，vendored：版本锁定 + 哈希校验）原样直用，全部 ops 不重写不代理；自研只做它没有的增量层。
2. **无头编辑器常驻**——`godot --headless --editor` 由 gateway 看护常驻为不可见后端（上游 opt-in `GODOT_AI_ALLOW_HEADLESS=1`）。编辑器从 GUI 变成 API，用户只见 anfogame 壳。
3. **渲染分离，窗口收编**——headless 无渲染是物理事实：一切「看与玩」由独立带渲染的游戏进程承担；画面进壳的唯一通道 = 原生窗口收编（pid → HWND → 去边框 → Win32 `SetParent`，仿 Godot 官方 Embed Game），**不做帧流**。
4. **git 即版本控制**——用户项目就是普通 git 仓库：历史、diff、回滚全走成熟 git 工具链，无 checkpoint 封装。监督语义一句话：**改动即工作区差异，回滚即 git checkout/reset**。
5. **工作项目实体**——项目是 agent 应具备的基础能力对象：`Project{id, name, path, createdAt, lastOpenedAt}`；`Session{id, projectId, 来源 agent, 起止时间}`，工具调用记账归属 session；注册表存 gateway 的 SQLite（Drizzle）。

## 3. 架构拓扑

```
外部编码 agent ──┐                     ┌─ godot-ai 工具面（TS 翻译层 ⇄ WS ⇄ GDScript 插件）
                 ├─→ gateway 聚合工具面 ┼─ 项目实体 / session 记账（SQLite）
壳内 chat agent ──┘   （唯一入口+审计）  └─ headless 看护 · test_run 等增量工具

Electron 壳：原生窗口收编 · chat 面板 · 项目管理 UI（gateway 以 sidecar 子进程运行）
```

| 组件 | 技术 | 职责 |
|---|---|---|
| godot-ai（vendored） | 上游 MIT，重新 vendor，版本锁定 + 哈希校验 | GDScript 插件 = ops 真正执行体，直用不重写；Python server 不运行（仅作协议参考） |
| gateway | Bun + Hono + Drizzle/SQLite，TypeScript | **项目配套**（boot env 绑定单项目）：headless 看护（失联即 `E_EDITOR_DOWN` fail-fast）；TS MCP 翻译层（**去 Python 化**，R2）；聚合端点 = **唯一工具入口**（禁直连 godot-ai 原生端口）+ **只读审计**（不拦截不审批）；session 记账；`test_run` 等增量工具（多项目并行 = 多实例，端口按项目分配） |
| 壳 | Electron + TypeScript（electron-vite） | manager 页（项目发现/CRUD/启动，项目即目录：元数据在项目 `.anfogame/`）+ workspace 窗（每窗一套配套随项目启动）；Win32 窗口收编走 FFI；chat 面板（Cline SDK Agent 运行时，见 [clineSDK.md](docs/specs/clineSDK.md)）；UI（Vue + shadcn-vue + Tailwind） |

驾驶者语义：双轨**平等**，共用同一聚合工具面。外部 agent 的审批/监督自理；壳内 chat 直接执行不弹确认（git 兜底 + 只读审计）。安全：capability/HMAC 握手 fail-closed（无凭证即拒绝，承前代 F2 结论）。

工程宪法：SSOT（契约先行，TS 类型与客户端自动生成，工具面/IPC 单一事实来源）、fail-fast（不静默吞错，降级不得掩盖缺陷）、全程 TypeScript、杜绝 `any`。

## 4. 里程碑与决策门（壳/预览风险先行）

**计划到 M3 为止，不设长期路线图；后续需求按实际使用调整。**

| 阶段 | 内容 | 决策门（验收） | 失败预案 |
|---|---|---|---|
| **M0 预览风险门** | Electron 壳骨架；Win32 最小闭环：pid → HWND → 去边框 → `SetParent` → 占位 div 矩形同步；被收编进程用 stock Godot 跑官方 demo（不依赖 gateway） | 壳内实机试玩、键盘鼠标原生直达、任务栏无独立窗 | 官方同款降级 = 浮动窗口；**不回退帧流** |
| **M1 gateway 地基** | 重新 vendor godot-ai（锁版本 + 哈希）；Bun gateway：headless 看护、TS MCP 面、聚合唯一入口 + 审计、项目实体 + SQLite + session 记账、`test_run`；1 个最小 2D 模板（可运行 + 含测试） | 模板 → 产出可运行游戏；`test_run` 通过；审计可查 | TS 翻译层与上游协议冲突 → 锁版本 + MIT vendored patch 兜底 |
| **M2 外部 agent 全程** | 外部编码 agent 经聚合 MCP 在**壳启动的项目配套**上：多轮迭代（`editor_start`/`editor_call`，gateway boot 绑定该项目）→ `test_run` 自证 → git 提交（项目创建/登记归壳 manager 页，2026-12-02 收敛；多项目并行 = 多配套实例，端口按项目分配） | 在既有项目上分阶段产出可玩 2D 游戏（可运行、可玩、测试过） | —— |
| **M3 壳整合** | chat 面板经 Cline SDK 轻量 `Agent` 驱动聚合工具面（provider 抽象由 `@cline/llms` 承担，直连 MiniMax CN；选型、路径与机制见 [clineSDK.md](docs/specs/clineSDK.md)），chat UI 由 assistant-ui Vue 绑定承载（RuntimeAdapter external-store；选型与机制见 [assistant-ui/vue.md](docs/specs/assistant-ui/vue.md)）；项目管理 UI；M0 收编 POC 升级为项目感知的试玩。**前置门：clineSDK.md P0 冒烟通过（含 assistant-ui 渲染层增量冒烟）** | 无外部 agent，纯壳内从建项目走到试玩；外部 agent 路径回归无损 | P0 冒烟不过 → 回退自研 provider 抽象（MiniMax CN 适配器）与自研 Vue chat 组件，不影响 M1/M2 |

## 5. 边界（当前）

- 平台：**Windows 优先**；窗口收编与模型 provider 均留抽象层，X11 / 更多 provider 按需再加。
- 不做：素材 Studio、发布、多人、云/登录；壳内审批/回滚 UI、worktree 沙箱（git 已兜底）。
- 生成验收 = 分阶段产出；不承诺一句 prompt 零人工。

## 6. 风险与继承教训

| # | 风险 / 约束 | 对策 |
|---|---|---|
| R1 | 原生窗口收编是最大技术风险（前代 Tauri 曾因 MSVC 阻塞；换 Electron 后 Rust 工具链风险消除，Win32 手术风险仍在） | M0 最先验证；失败预案浮动窗口降级 |
| R2 | godot-ai WS 协议是上游内部契约，无稳定性承诺 | 版本锁定 + 哈希校验、契约测试、MIT vendored patch 兜底 |
| R3 | godot-ai 硬约束「必须有活编辑器进程」 | gateway 看护常驻 + `E_EDITOR_DOWN` fail-fast |
| R4 | headless 无 GPU 渲染 | 看/玩全部走独立渲染实例，壳只做窗口手术 |
| R5 | 注入 GDScript 类型推断失败会整体拒载 | 每次注入必过真实 boot 冒烟（`test_run` 承担） |
| R6 | 进程管理陷阱：只按显式 PID 杀进程；fnm PATH 环境 | 只按记录的 PID 终止子进程；启动脚本显式 PATH（uv/Python 坑随去 Python 化消亡） |
| R7 | 路径逃逸（越权写项目目录之外） | 路径监禁：一切文件操作限制在当前项目 path 下 |
