# anfogame · clineSDK

> Cline SDK（`@cline/sdk`）在壳内 chat agent（M3）的选型结论与集成机制。只写「仍然为真的机制与取舍」。
> 纲领与里程碑见 [PLAN.md](../../PLAN.md)，既有机制见 [DESIGN.md](DESIGN.md)。
> 评审定稿：2026-12-01，SDK `@cline/sdk@0.2.2`，Electron 45.5.0（内置 Node 24.22.3）实测。

## 1. 选型结论

**可行，有条件采纳**：壳内 chat agent 的 provider 抽象与 agent loop 由 Cline SDK 承担，替代原「自研 provider 抽象 + MiniMax CN 适配器」方案——provider 流式/工具协议/usage 记账是自研工作量的大头，SDK 已覆盖，符合灵魂机制 1「直用优先，永不 fork」。

两条路径：

- **路径 A（推荐起点）：轻量 `Agent`**（`@cline/agents` 经 `@cline/sdk` 重导出）+ `createTool()` 包装 gateway 聚合工具面。依赖最小、bundle 轻。**MCP server 工具与 skills 已于 2026-12-02 在本路径接入**（直用 `@cline/core` 导出的 MCP/skills 工具箱，见 §4.1；不引入 ClineCore 运行时）。
- **路径 B（升级选项）：ClineCore 全家桶**（checkpoint / compaction / sub-agents / automation / 内建工具）。当需要这些能力时再评估；启用时必须 `backendMode: "local"` 硬编码（默认 `auto` 会尝试 spawn 后台 hub daemon），并先验证 `~/.cline` 数据目录与用户已装 Cline CLI/插件的隔离。

## 2. 路径 A vs B（取舍）

| | A：轻量 `Agent` | B：ClineCore |
|---|---|---|
| 会话持久化 | 自管：`snapshot()/restore()` 存取消息历史，SSOT 单库落 gateway SQLite（贴 PLAN 机制 5 / G3） | 自带 `~/.cline/sessions.db`，与 gateway 记账形成双库 SSOT 冲突（B 的主要架构代价） |
| 内置工具 | 无——产品本来就不要（工具面须收敛到 gateway 聚合入口） | 有但须 `enableTools: false` 显式关闭 |
| compaction / checkpoint / sub-agents | 无，按需自研简版 | 全带 |
| 体积与风险面 | 小 | 重（OTel 套件 10+ 包）+ 全局目录共享风险 |

## 3. 实测事实（2026-12-01）

- Electron 45.5.0 内置 Node **24.22.3** ≥ SDK engines 要求的 22（`ELECTRON_RUN_AS_NODE` 实测）。
- `@cline/core@0.2.2` 依赖全为纯 JS（ws / zod / jiti / yaml / simple-git / OTel / MCP SDK 等），**无原生模块**，免 electron-rebuild。
- `node:sqlite` 在 Electron 内置 Node 中可用（实测建表/插入/查询）——B 路径会话存储的前提成立。
- `@cline/sdk` 为 **ESM-only**（`type: module`）；壳 main 输出 CJS → 由 electron-vite（rollup）bundle 进 main 产物，不 externalize（P0 验证项）。
- provider：内置 `minimax` preset；兜底 `openai-compatible` + `baseUrl`/`headers` 显式指定 MiniMax CN 端点。
- 工具协议：`createTool` 要求 snake_case（gateway 工具面命名天然一致）、zod/JSON Schema、结构化错误返回（可直接映射 gateway `{c, data}` 信封）、`lifecycle.completesRun`、`context.signal/emitUpdate`。

## 4. 集成边界

- **agent loop 不进 renderer**：API key 只在主进程（或独立 agent sidecar）；renderer 只收 IPC 事件流做流式渲染。两种形态 IPC 契约不变；若严守「主进程不承载业务逻辑」，可将 loop 下沉独立 agent sidecar（Node runtime）。
- **SDK 纯后端，无 UI 导出**：`@cline/sdk` 即 `@cline/core` 的别名导出（npm 实查，唯一依赖 core），只提供 agent loop / provider 抽象 / `createTool` / 会话持久化 / MCP client / 遥测，核心依赖全为 Node 侧（ws / zod / OTel / MCP SDK 等），**不含任何 UI 组件**；「前端面」仅有事件订阅 API（`subscribe` / `assistant-text-delta` / `emitUpdate`）——数据接口而非 UI。chat UI 由壳 renderer 自建（M3 = assistant-ui Vue 绑定，见 [assistant-ui/vue.md](assistant-ui/vue.md)），集成边界即 IPC 事件流。
- **工具面收敛**：不启用 SDK 内置 `run_commands`/`editor`/`read_files` 等，一切工具经 gateway 聚合唯一入口（B 路径须 `enableTools: false` + `extraTools`）。例外：MCP server 工具与 `load_skill`（见 §4.1）——同为模型可调工具，但不经 gateway（MCP 是用户显式配置的外部服务器，skills 是本地只读文件）。

### 4.1 MCP / skills 接入事实（2026-12-02 落地，SDK 0.2.2 实测）

- **全部从 `@cline/sdk` 主入口 re-export，零新依赖**：`InMemoryMcpManager` / `createDefaultMcpServerClientFactory`（stdio/SSE/streamableHttp）/ `createMcpTools` / `parseMcpServerRegistration` / `parseAgentSkillMarkdown`。
- **接线形态**：轻量 `Agent` 配置面直配 `tools` + `hooks`（**不走 plugins**——全部异步装配可在构造 Agent 前完成，控制器模式比 plugin 间接层更可测）；`hooks.beforeRun` 返回 `{ appendContext }` 每轮注入 skills 索引（SDK 契约：注入为 run 首请求前的 `<hook_context>` user 消息——`role=user` + `metadata.displayRole:'system'`、与触发消息同毫秒 createdAt，SDK 注释明言「displayRole: "system" 对 client transcript 隐藏」，宿主投影/标题派生必须按该标记过滤；返回 undefined 不注入）。
- **MCP 实测事实**：`createMcpTools` 产物工具名 = `{serverName}__{toolName}`（超长做截断处理），`execute` **直接返回 callTool 原始结果**（非 `{output}` 包装——与 `createTool` 的包装形态不同，SDK 运行时两者都接受）；settings 条目接受**扁平形态**（stdio/url 两臂 + `disabled`/`timeout`，`timeout` 为 settings 键 → 注册级 `timeoutSeconds`），坏条目 `parseMcpServerRegistration` 抛错（支撑 per-entry 隔离）；`registerServer` 的连接时机以 `listServers()` 状态校验 + 显式 `connectServer` 补连兜底（不依赖急切/惰性假设）。
- **skills 实测事实**：`parseAgentSkillMarkdown(content, directoryName)` 严格校验 Agent Skills 规范（frontmatter name+description 必填，缺即抛）；skills 发现 = 自制目录扫描（`<root>/<name>/SKILL.md`）+ 该解析器，不走 ClineCore 的 config/watcher 体系。
- 机制与配置面详情见 [DESIGN.md §8.5](DESIGN.md)。
- **遥测显式关闭**：posthog-node peerDep 与 OTel 导出器不启用。
- **事件系统不可混用**：`Agent` 用 `subscribe()` + `"assistant-text-delta"` + `result.outputText`；ClineCore 用 `subscribe()` + `agent_event` 载荷 + `result.text`。

## 5. 风险与对策

| # | 风险 | 对策 |
|---|---|---|
| 1 | SDK 0.x API 漂移（0.0.x→0.2.x 已有破坏性变更） | 锁精确版本；升级必须重过 P0 冒烟 + 工具契约测试 |
| 2 | ESM-only vs 壳 main CJS 输出 | electron-vite bundle，P0 验证 build 产物 |
| 3 | MiniMax CN 的 OpenAI 兼容层 function calling 兼容质量 | P0 用 `openai-compatible` + 显式 CN baseUrl 冒烟 |
| 4 | B 路径数据目录隔离、hub daemon 误 spawn | `backendMode: "local"` 硬编码 + 目录隔离验证 |
| 5 | 遥测外发 | 产品内显式关闭 |

## 6. P0 冒烟门（进入 M3 实施的前置条件）

1. `@cline/sdk@<精确版本>` 装入 apps/shell，`electron-vite build`（ESM→CJS bundle）通过；
2. Electron 主进程跑 `Agent`（`openai-compatible` + MiniMax CN baseUrl）+ 1 个 mock tool：事件流→IPC→renderer 流式渲染 + `abort()` 生效；
3. （评估 B 路径时）`local` 模式不 spawn hub、`~/.cline` 目录隔离验证；
4. gateway 工具 schema ↔ `createTool` 定义的 drift 契约测试；
5. （可选）Bun 下 ClineCore 冒烟，通过则 gateway 内嵌 loop 形态可选。

P0 不过 → M3 回退自研 provider 抽象（MiniMax CN 适配器），不影响 M1/M2。
