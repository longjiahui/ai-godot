# anfogame · assistant-ui/vue

> assistant-ui Vue 绑定（`@assistant-ui/vue`）在壳内 chat 面板（M3）的选型结论与集成机制。只写「仍然为真的机制与取舍」。
> 纲领与里程碑见 [PLAN.md](../../../PLAN.md)，Cline SDK 侧见 [clineSDK.md](../clineSDK.md)，既有机制见 [DESIGN.md](../DESIGN.md)。
> 评审定稿：2026-12-01，`@assistant-ui/vue@0.0.8`（npm registry 实查）。

## 1. 选型结论

**可行，有条件采纳**：chat 面板 UI 层由 assistant-ui 官方 Vue 绑定承担（流式渲染、消息模型、工具卡、composer、thread list），替代自研轻量 Vue chat 组件——流式消息模型与工具调用 UI 是自研工作量的大头，绑定已覆盖，符合灵魂机制 1「直用优先，永不 fork」。主要风险是 0.0.x 早期成熟度，以隔离层 + 锁精确版本 + P0 同门冒烟约束。

## 2. 核验事实（2026-12-01）

- `@assistant-ui/vue@0.0.8`：官方一等 Vue 绑定（npm latest，2026-11-18 发布，首版 2026-10-06）；ESM-only；peer = `vue ^3.5.0`（壳 3.5.46 满足）+ `@types/react`（dev 依赖即可）；依赖 `@assistant-ui/core` / `@assistant-ui/store` / `@assistant-ui/tap`，与 `@assistant-ui/react` **共享同一 runtime**（非社区移植）。
- 两条 runtime 路径：
  - **AISDKChat（不采用）**：需真实 `react` 包 + HTTP `/api/chat` 端点——壳内 chat 走 IPC，不引 HTTP 服务；
  - **RuntimeAdapter（采用）**：`ExternalStoreAdapter`（`@assistant-ui/core`）+ `ExternalStoreRuntimeCore` / `AssistantRuntimeImpl`（`@assistant-ui/core/internal`），`AuiConfig({ threads: RuntimeAdapter(runtime) })`；`react` alias 到 `@assistant-ui/tap/standalone-shim` 后**完全免 React**。消息状态归应用自有 store，与 clineSDK.md §4「agent loop 不进 renderer，renderer 只收 IPC 事件流」精确匹配。
- Vue 样式组件注册表走 **shadcn-vue**：`components.json` 注册 `https://r.assistant-ui.com/vue/{name}.json`，`npx shadcn-vue@latest add @assistant-ui/thread @assistant-ui/thread-list`；主题 token = shadcn color utilities（bg-background / text-foreground 等），与壳 shadcn-vue（`components.json` style `reka-nova`）/Tailwind 直接兼容。注册表现仅 thread / thread-list 两项（React 侧 120+ elements 不通用）。
- thread 套件渲染内容：空态与建议、消息列表、markdown-it 正文、reasoning 折叠、**tool-fallback（状态/参数/结果折叠卡）**、composer、滚动锚定；thread-list：新建/搜索/日期分组/Archive/Delete。
- **工具 UI 必须是 Vue 组件**（`Tools({ toolkit })` 或 `aui.tools.setToolUI`）；React 渲染器在 Vue 侧不渲染。
- ESM-only 只影响 renderer（Vite 处理），与 main/preload 的 CJS 输出无冲突（区别于 `@cline/sdk` 进 main 的 bundle 议题）。
- 部分外部资料仍称该包「未发布 npm」——已证伪；以 [llms.txt](https://www.assistant-ui.com/llms.txt) 的 `/docs/vue/*` 为准。

## 3. 集成架构（M3）

```
main：Cline SDK Agent（loop + API key；subscribe: assistant-text-delta / emitUpdate / tool lifecycle / result）
  ↓ IPC 事件流（src/shared/ipc.ts 扩展 chat 通道，三端 SSOT 不变）
renderer：自有 reactive store（消息投影；持久化 SSOT 仍是 gateway SQLite——assistant-ui 不接管持久化，不用 assistant-cloud）
  ↓ ExternalStoreAdapter { messages, isRunning, convertMessage, onNew, onCancel, adapters.threadList }
  ↓ RuntimeAdapter(@assistant-ui/core/store) → AuiProvider
registry thread.vue（流式文本 + 工具卡 + composer）
```

- `onNew` → IPC invoke 发送用户消息；`onCancel` → IPC invoke → main `Agent.abort()`；`adapters.threadList` 对接 gateway session 列表（或 v1 单会话）。
- Cline 事件 → `ThreadMessageLike` 映射为自研纯函数层（vitest 锁定）；v1 只覆盖 text delta + tool-call 两类。

## 4. 集成边界

- alias（`react` → `@assistant-ui/tap/standalone-shim` 及 `react/compiler-runtime`）仅进 electron-vite **renderer 段** `resolve.alias`，main/preload 不动。
- 锁精确版本；`@assistant-ui/vue` 调用收敛在独立组件目录（隔离层，可整体替换回自研 Vue chat 组件）。
- v1 工具 UI：tool-fallback + 至多 1~2 个定制（如 `test_run` 结果卡）。
- 不采用：AISDKChat / `useChatRuntime`、assistant-cloud（PLAN 边界「不做云/登录」）、React island / veaury 混挂（官方 Vue 绑定已覆盖）。

## 5. 风险与对策

| # | 风险 | 对策 |
|---|---|---|
| 1 | 0.0.x 早期成熟度（6 周包龄；React 线 0.0.x→0.15.x 有破坏性漂移先例）；依赖 `@assistant-ui/core/internal` 高级入口（官方自述「变更更快」） | 锁精确版本；隔离层收敛调用面；升级必须重过冒烟 |
| 2 | Cline 事件 → 消息模型映射自研（无 Cline adapter） | 纯函数映射层 + 单测；v1 两类 part |
| 3 | 定制工具 UI 须 Vue 重写（React 版不可用） | v1 用 tool-fallback + 1~2 个定制卡 |
| 4 | Vue 注册表能力远小于 React 侧（缺 code-diff 等 elements） | v1 需求 = thread+message+composer，现覆盖；缺的按需自写 |
| 5 | alias 配置位置污染 main/preload | 仅 renderer 段；P0 build 验证 |

## 6. P0 增量冒烟（并入 clineSDK.md P0 门）

1. renderer 锁版本安装 `@assistant-ui/vue@<精确版本>` + `@assistant-ui/core` + `@assistant-ui/tap` + `-D @types/react`；`electron-vite build` + `vue-tsc` 通过（standalone-shim alias 生效，产物无 react）。
2. mock IPC 事件流（模拟 `assistant-text-delta`）→ store → RuntimeAdapter → thread 流式渲染。
3. `onCancel` → main `abort()` 传播生效。
4. 1 个 mock tool-call part → tool-fallback 渲染。

P0 不过 → chat 面板回退自研轻量 Vue chat 组件（流式文本 + 工具卡 + composer），不影响 M3 其余事项。

## 7. 实机坑：external-store 同引用快照吞流式更新（2026-12-02）

**症状**：agent 对话全程无流式显示，内容只在 run 结束一次性出现；用户消息也要到 run 开始才显示。

**根因**（`@assistant-ui/core@0.3.38`，`external-store-thread-runtime-core.js`）：`_updateStoreSnapshot` 在 `oldStore.messages === store.messages` 且 `convertMessage` 同引用且 `isRunning` 未变时 **early-return，不重算消息**；且 `ThreadMessageConverter` 按源对象引用缓存转换结果。external-store 的契约是**不可变快照**（React 习惯：每次给新数组 + 新消息对象）；而 Vue 侧自有 store 习惯原地 mutate（text-delta 追加进同一消息对象、同一数组引用）——同引用提交让 core 判定「无变化」，流式 delta 全被吞，只有 `isRunning` 翻转（run 起止）才触发整表重建。

**对策**（`chat/runtime.ts::buildAdapter`，已锁定）：每次 `sync()` 提交 `messages: [...state.messages]`（浅拷贝新引用）+ `convertMessage: (m) => convertChatMessage(m)`（每次新函数身份 → 换新 converter 强制全量重算）。chat 规模下开销可忽略。

**通用规则**：凡 Vue reactive store 对接 React 系 external-store（对比旧引用决定是否重算），必须在提交边界给「新身份」——浅拷贝数组/新包装函数，不能依赖原地 mutate 被感知。
