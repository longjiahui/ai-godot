# anfogame · gateway ↔ 壳 协议

> 本文件是 gateway 与壳（Electron main）之间协议的**描述文档**：wire 语义、端点、保证机制与变更纪律。
> 协议的**事实来源（SSOT）是契约 spec 与其生成物**，本文只描述不改契约；改契约必须与再生成产物、本文同步同一提交。
> godot-ai 插件↔gateway 的 WS 帧语义 file:line 证据见 [apps/gateway/docs/protocol.md](../../apps/gateway/docs/protocol.md)。

## 1. 契约 SSOT 与生成管线

| 面 | SSOT spec | 生成物（勿手改） | 消费方 |
|---|---|---|---|
| HTTP（工具面 / chat 会话面 / 审计面 / 健康面） | [apps/gateway/openapi.yml](../../apps/gateway/openapi.yml) | `src/http/generated/schema.d.ts`（exports `@anfogame/gateway/http-schema`） | gateway handlers 响应类型；壳 GatewayClient 的路径/方法/DTO |
| WS（godot-ai 插件拨入面） | [apps/gateway/asyncapi.yml](../../apps/gateway/asyncapi.yml) | `src/godotai/generated/ws-messages.d.ts` | gateway 握手帧类型（ws-contract-lock.ts AssertEqual） |

生成与 drift 拦截：`pnpm contract:gen`（重生成两个产物）· `pnpm contract:check`（再生成到临时目录逐字节 diff，verify 一并执行）。**spec 改动与生成物不同步 = verify 红。**

请求体校验面：gateway 侧 zod `.strict()`（[src/http/api.ts](../../apps/gateway/src/http/api.ts)，与 openapi body 对应）——形状漂移由 gateway 集成测试（[chat-threads.test.ts](../../apps/gateway/tests/chat-threads.test.ts)）+ 壳兼容测试拦截。

## 2. 正确性保证矩阵（谁锁什么）

| 层 | 机制 | 锁住 |
|---|---|---|
| 编译期 | 壳 import 生成 `paths` 类型 → openapi-fetch 路径字面量方法 | 端点路径 / HTTP 方法 / 工具名枚举 / 查询与头参数 / DTO 形状——写错即 typecheck 红 |
| 编译期 | AssertEqual 契约锁（client.ts / ws-contract-lock.ts / gateway-tools.contract） | spec 工具枚举 ↔ `TOOL_NAMES`（registry SSOT）；spec 信封错误臂键集；WS AuthHello/AuthResponse ↔ handshake.ts 校验类型 |
| 测试期 | [gateway-client-compat.test.ts](../../apps/gateway/tests/gateway-client-compat.test.ts)：真 buildApp + 真 SQLite + 壳 GatewayClient（fetch 注入内存直连） | 端到端 wire 一致性：thread 全生命周期 CRUD、callTool 信封 data 透传、x-anfogame-session 头归属、业务错误结构化、401 fail-closed |
| 测试期 | gateway chat-threads.test / registry.test / protocol.test / handshake.test | 各端点行为、schema strict、WS 帧校验与 HMAC |
| 运行期 | 壳 unwrapEnvelope（unknown 运行时收窄）+ gateway zod strict / WS strictJsonParse | 契约漂移以结构化错误暴露（E_GATEWAY_BAD_RESPONSE / E_BAD_REQUEST / 1008 关帧），不静默 |

已知边界：openapi-fetch 的 `Readable` 助手会把 `data: null` 字面量字段从客户端类型剥掉（`NonNullable<null> extends $Write` 恒真），壳侧信封错误臂因此用运行时结构（ErrArm 语义）+ 兼容测试锁 wire 形状，不依赖被剥弱的类型。

## 3. HTTP 面语义

- **传输**：`http://127.0.0.1:<port>`（port = 插件发现端口 `ANFOGAME_GODOTAI_HTTP_PORT`，默认 8000，与 vendored 插件 EditorSetting 一致——单实例硬约束）。
- **鉴权 fail-closed**：除 `GET /health` 外全部需要 `Authorization: Bearer <ANFOGAME_GATEWAY_TOKEN>`；未配置或不匹配 → 401。`/godot-ai/status` 用独立 capability bearer（插件专用，不在壳协议内）。
- **唯一例外 = MCP 协议面 `/mcp`**：鉴权模式由 `ANFOGAME_GATEWAY_MCP_AUTH`（`required|optional`，**缺省 optional = 免鉴权**）决定——`optional` 时**未带 Authorization 头**的请求放行（带了头一律校验，错凭证/畸形头仍 401），此类工具调用审计记 `unauthenticated=true`；`required` 时与工具面同口径 fail-closed。其余 HTTP 面（tools/audit/sessions/chat-threads）恒 fail-closed。
- **信封**（全端点 200）：`{ c: 0, data }` | `{ c: <错误码>, data: null, message }`。业务错误 HTTP 200 + 信封；非业务错误 500 + E_INTERNAL；message 仅展示，排障尾迹由 GatewayError.details 并入 message。
- **错误码全集**：spec `EnvelopeError.c` 枚举（E_BAD_REQUEST / E_AUTH_REQUIRED / E_CHAT_THREAD_NOT_FOUND / E_PROJECT_INVALID / E_PATH_ESCAPED / E_PORT_OCCUPIED / E_GODOT_MISSING / E_GODOT_SPAWN_FAILED / E_EDITOR_DOWN / E_TEST_FAILED / E_TIMEOUT / E_GODOT_AI / E_SAND3D_ENV_MISSING / E_SAND3D_PROGRAM_FAILED / E_SAND3D_DOCS_MISSING / E_EDITOR_DOCS_MISSING / E_INTERNAL）。
- **端点**：
  - `GET /health`（免鉴权，sidecar 就绪判定）
  - `GET /tools` · `POST /tools/{name}`（聚合面唯一入口；`x-anfogame-session` 头 = 记账归属；工具名枚举锁 TOOL_NAMES（`test_run / editor_start / editor_stop / editor_status / editor_call / editor_docs / sand3d_run / sand3d_docs`——gateway 是项目配套，boot env 绑定单项目，全部工具作用于它，无 projectId 入参）；入参真实校验 = registry zod）
  - `POST /mcp`（MCP streamable-HTTP 端点，**stateless**：每请求独立 server+transport、无 session 表，`enableJsonResponse` 单 JSON 响应；GET/DELETE 恒 405。工具面与 stdio/HTTP 三面同源 = `src/mcp-server.ts` 工厂（同一 registry + 信封投影），记账 source=`mcp-http`、sessionId 无归属。外部客户端接入 = URL `http://127.0.0.1:<port>/mcp` + 头 `Authorization: Bearer <token>`；launcher 运行信息块展示该 URL 与掩码 token。**鉴权模式可配**：`ANFOGAME_GATEWAY_MCP_AUTH=optional`（缺省）时外部客户端可不带任何头直接接入，带头仍校验；免凭证调用在审计 `ToolCallRow.unauthenticated` 标 true）
  - `POST/GET /chat-threads`（create 载荷 `{title?}`，projectId 由 gateway stamp = boot 项目；list 默认过滤已归档）、`GET /chat-threads/{id}`、`PUT /chat-threads/{id}/snapshot`、`PATCH /chat-threads/{id}`（{title?, archived?} 至少一项；archived=true 软删）、`DELETE /chat-threads/{id}`（thread 1:1 gateway session；删 thread 留 session 行）
  - `GET /audit`、`GET /sessions`（只读）
- **多实例语义**：多项目并行 = 每 workspace 一个 gateway 实例（端口对由壳分配并注入 env；DB = `<项目>/.anfogame/gateway.db`；编辑器端口经插件注入补丁的 `GODOT_AI_HTTP_PORT/WS_PORT` env 与实例对齐；capability record 文件名按端口区分）。外部 MCP 接入同用该实例的 env 组合。
- **工具结果语义**：`POST /tools/{name}` 的 `data` 为该工具返回 JSON（openapi 记为 unknown，registry 校验入参）；壳侧 `callTool` 把信封业务错误转为结构化 outcome（`{ ok:false, errorCode, errorMessage }`）回传模型，`callToolStrict` 上抛 ServiceError 交 IPC 信封。

## 4. WS 拨入面语义（AsyncAPI 面）

- **传输**：`ws://127.0.0.1:{ws_port}`（默认 9500，经 capability 发现）；全部消息 = UTF-8 文本帧上的 JSON 对象；握手前帧上限 8 KiB、认证后 4 MiB；loopback ≠ 认证（HMAC 四步握手）。
- **握手定序**（5s 预算）：`auth_hello`（插件）→ `auth_challenge`（gateway，6 键精确集）→ `auth_response`（插件，12 键精确集；proof 通过才提帧上限）→ `handshake_ack`（gateway，3 键精确集）。版本门 = `server_version` 精确相等（恒 `4.4.2`）。close code：1008 / 4001（重复 session）/ 4002（版本或阶段或 Godot<4.7）/ 4003（nonce/proof 失败）。
- **命令往返**：gateway → 插件 `CommandRequest{request_id, command, params?}`；插件 → gateway `CommandResponse{request_id, status, data?, error?, readiness, error_watermark?}`（每响应带 readiness）；deferred 命令由最终帧携带同一 request_id 结算（gateway pending 表 + 超时作废）。
- **事件帧**：`{type:"event", event, data}`（scene_changed / play_state_changed / readiness_changed / custom_tools_changed / plugin_event / telemetry_opt_out）。

## 5. 壳侧 sidecar 生命周期契约（传输层，见 shell `src/main/gateway/manager.ts`）

1. 壳启动配套 = **每项目实例独立 spawn 自己的 sidecar**（`apps/gateway/src/index.ts`；端口对/DB/boot 项目 env 全部按实例注入，无「复用已有实例」分支——多项目并行后端口隔离，复用不存在）；`GET /health` 只作就绪判定（20s 超时 fail-fast）。
2. spawn 时 token = env 透传 || 壳生成随机值（经 env 注入子进程，壳留存最近值供 launcher 运行信息块展示）；bun 解析链 `ANFOGAME_BUN` → PATH → `~/.bun/bin` → fnm 全局。
3. 就绪 = `/health` 200（20s 超时 fail-fast，附 stderr 尾迹）；壳退出只终止自己 spawn 的子进程（R6 显式 PID）。sidecar 崩溃后下次 gateway 域调用自动重 spawn（token 可能重新生成，launcher 以下次 companion-list 拉取为准）。

## 6. 变更纪律

1. 改协议 = 改 spec（openapi.yml / asyncapi.yml）→ `pnpm contract:gen` → 生成物与 spec **同一提交**（`contract:check` 拦截漂移）。
2. 破坏性变更同步：壳 client 语义、gateway handler、本文、DESIGN.md 对应章节。
3. 文档只写「仍然为真的机制与取舍」；细节取证类内容归 protocol.md / 各 spec。
