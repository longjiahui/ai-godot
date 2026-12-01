# anfogame · gateway ↔ 壳 协议

> 本文件是 gateway 与壳（Electron main）之间协议的**描述文档**：wire 语义、端点、保证机制与变更纪律。
> 协议的**事实来源（SSOT）是契约 spec 与其生成物**，本文只描述不改契约；改契约必须与再生成产物、本文同步同一提交。
> godot-ai 插件↔gateway 的 WS 帧语义 file:line 证据见 [apps/gateway/docs/protocol.md](../apps/gateway/docs/protocol.md)。

## 1. 契约 SSOT 与生成管线

| 面 | SSOT spec | 生成物（勿手改） | 消费方 |
|---|---|---|---|
| HTTP（工具面 / chat 会话面 / 审计面 / 健康面） | [apps/gateway/openapi.yml](../apps/gateway/openapi.yml) | `src/http/generated/schema.d.ts`（exports `@anfogame/gateway/http-schema`） | gateway handlers 响应类型；壳 GatewayClient 的路径/方法/DTO |
| WS（godot-ai 插件拨入面） | [apps/gateway/asyncapi.yml](../apps/gateway/asyncapi.yml) | `src/godotai/generated/ws-messages.d.ts` | gateway 握手帧类型（ws-contract-lock.ts AssertEqual） |

生成与 drift 拦截：`pnpm contract:gen`（重生成两个产物）· `pnpm contract:check`（再生成到临时目录逐字节 diff，verify 一并执行）。**spec 改动与生成物不同步 = verify 红。**

请求体校验面：gateway 侧 zod `.strict()`（[src/http/api.ts](../apps/gateway/src/http/api.ts)，与 openapi body 对应）——形状漂移由 gateway 集成测试（[chat-threads.test.ts](../apps/gateway/tests/chat-threads.test.ts)）+ 壳兼容测试拦截。

## 2. 正确性保证矩阵（谁锁什么）

| 层 | 机制 | 锁住 |
|---|---|---|
| 编译期 | 壳 import 生成 `paths` 类型 → openapi-fetch 路径字面量方法 | 端点路径 / HTTP 方法 / 工具名枚举 / 查询与头参数 / DTO 形状——写错即 typecheck 红 |
| 编译期 | AssertEqual 契约锁（client.ts / ws-contract-lock.ts / gateway-tools.contract） | spec 工具枚举 ↔ `TOOL_NAMES`（registry SSOT）；spec ProjectInfo/ProjectCreateOutcome/ProjectPrecheck ↔ IPC 契约（shared/ipc.ts）；spec 信封错误臂键集；WS AuthHello/AuthResponse ↔ handshake.ts 校验类型 |
| 测试期 | [gateway-client-compat.test.ts](../apps/gateway/tests/gateway-client-compat.test.ts)：真 buildApp + 真 SQLite + 壳 GatewayClient（fetch 注入内存直连） | 端到端 wire 一致性：thread 全生命周期 CRUD、callTool 信封 data 透传、x-anfogame-session 头归属、业务错误结构化、401 fail-closed |
| 测试期 | gateway chat-threads.test / registry.test / protocol.test / handshake.test | 各端点行为、schema strict、WS 帧校验与 HMAC |
| 运行期 | 壳 unwrapEnvelope（unknown 运行时收窄）+ gateway zod strict / WS strictJsonParse | 契约漂移以结构化错误暴露（E_GATEWAY_BAD_RESPONSE / E_BAD_REQUEST / 1008 关帧），不静默 |

已知边界：openapi-fetch 的 `Readable` 助手会把 `data: null` 字面量字段从客户端类型剥掉（`NonNullable<null> extends $Write` 恒真），壳侧信封错误臂因此用运行时结构（ErrArm 语义）+ 兼容测试锁 wire 形状，不依赖被剥弱的类型。

## 3. HTTP 面语义

- **传输**：`http://127.0.0.1:<port>`（port = 插件发现端口 `ANFOGAME_GODOTAI_HTTP_PORT`，默认 8000，与 vendored 插件 EditorSetting 一致——单实例硬约束）。
- **鉴权 fail-closed**：除 `GET /health` 外全部需要 `Authorization: Bearer <ANFOGAME_GATEWAY_TOKEN>`；未配置或不匹配 → 401。`/godot-ai/status` 用独立 capability bearer（插件专用，不在壳协议内）。
- **信封**（全端点 200）：`{ c: 0, data }` | `{ c: <错误码>, data: null, message }`。业务错误 HTTP 200 + 信封；非业务错误 500 + E_INTERNAL；message 仅展示，排障尾迹由 GatewayError.details 并入 message。
- **错误码全集**：spec `EnvelopeError.c` 枚举（E_BAD_REQUEST / E_AUTH_REQUIRED / E_PROJECT_NOT_FOUND / E_PROJECT_NOT_SELECTED / E_CHAT_THREAD_NOT_FOUND / E_PROJECT_EXISTS / E_PROJECT_INVALID / E_PATH_ESCAPED / E_TEMPLATE_MISSING / E_VENDOR_MISSING / E_PORT_OCCUPIED / E_GODOT_MISSING / E_GODOT_SPAWN_FAILED / E_EDITOR_DOWN / E_TEST_FAILED / E_TIMEOUT / E_GODOT_AI / E_INTERNAL）。
- **端点**：
  - `GET /health`（免鉴权，sidecar 就绪判定）
  - `GET /tools` · `POST /tools/{name}`（聚合面唯一入口；`x-anfogame-session` 头 = 记账归属；工具名枚举锁 TOOL_NAMES（`test_run / editor_start / editor_stop / editor_status / editor_call`——项目实体管理已收敛壳专用 /projects 面，工具面无 project_*）；入参真实校验 = registry zod；editor_start/test_run 的 projectId 可选：显式入参 > 全局选中项目 > `E_PROJECT_NOT_SELECTED`）
  - `/projects`（壳专用项目管理面）：`GET`（活跃列表，默认过滤已归档）· `POST`（三模式判别创建：template minimal-2d / empty / register 登记，dir 必填绝对路径走 R7 监禁）· `GET/PATCH/DELETE /projects/{id}`（PATCH 仅 name/description，path 恒不可改，description null=清空；DELETE 硬删级联 threads、session 行悬挂保留；壳 UI 无删除入口）· `POST /projects/{id}/archive`（软删标记，不级联）· `GET /projects/register-precheck?dir=`（只读预检）
  - `GET/PUT /selected-project`（全局选中项目：内存态单值，壳推送，MCP 工具 projectId 缺省目标；projectId 必须存在且未归档，null=清除）
  - `POST/GET /chat-threads`（create 必带 projectId，恒项目绑定；list 默认过滤已归档 + `?projectId=`）、`GET /chat-threads/{id}`、`PUT /chat-threads/{id}/snapshot`、`PATCH /chat-threads/{id}`（{title?, archived?} 至少一项；archived=true 软删）、`DELETE /chat-threads/{id}`（thread 1:1 gateway session；删 thread 留 session 行）
  - `GET /audit`、`GET /sessions`（只读）
- **工具结果语义**：`POST /tools/{name}` 的 `data` 为该工具返回 JSON（openapi 记为 unknown，registry 校验入参）；壳侧 `callTool` 把信封业务错误转为结构化 outcome（`{ ok:false, errorCode, errorMessage }`）回传模型，`callToolStrict` 上抛 ServiceError 交 IPC 信封。

## 4. WS 拨入面语义（AsyncAPI 面）

- **传输**：`ws://127.0.0.1:{ws_port}`（默认 9500，经 capability 发现）；全部消息 = UTF-8 文本帧上的 JSON 对象；握手前帧上限 8 KiB、认证后 4 MiB；loopback ≠ 认证（HMAC 四步握手）。
- **握手定序**（5s 预算）：`auth_hello`（插件）→ `auth_challenge`（gateway，6 键精确集）→ `auth_response`（插件，12 键精确集；proof 通过才提帧上限）→ `handshake_ack`（gateway，3 键精确集）。版本门 = `server_version` 精确相等（恒 `4.4.2`）。close code：1008 / 4001（重复 session）/ 4002（版本或阶段或 Godot<4.7）/ 4003（nonce/proof 失败）。
- **命令往返**：gateway → 插件 `CommandRequest{request_id, command, params?}`；插件 → gateway `CommandResponse{request_id, status, data?, error?, readiness, error_watermark?}`（每响应带 readiness）；deferred 命令由最终帧携带同一 request_id 结算（gateway pending 表 + 超时作废）。
- **事件帧**：`{type:"event", event, data}`（scene_changed / play_state_changed / readiness_changed / custom_tools_changed / plugin_event / telemetry_opt_out）。

## 5. 壳侧 sidecar 生命周期契约（传输层，见 shell `src/main/gateway/manager.ts`）

1. 壳启动后按需 ensure：先 `GET /health` 探活——已有实例（外部 agent 的 MCP 实例）直接复用（须 env 显式 `ANFOGAME_GATEWAY_TOKEN`，否则 `E_GATEWAY_TOKEN_REQUIRED` fail-fast）；未运行则 spawn Bun sidecar（`apps/gateway/src/index.ts`）。
2. spawn 时 token = env 透传 || 壳生成随机值（经 env 注入子进程）；bun 解析链 `ANFOGAME_BUN` → PATH → `~/.bun/bin` → fnm 全局。
3. 就绪 = `/health` 200（20s 超时 fail-fast，附 stderr 尾迹）；壳退出只终止自己 spawn 的子进程（R6 显式 PID）。

## 6. 变更纪律

1. 改协议 = 改 spec（openapi.yml / asyncapi.yml）→ `pnpm contract:gen` → 生成物与 spec **同一提交**（`contract:check` 拦截漂移）。
2. 破坏性变更同步：壳 client 语义、gateway handler、本文、DESIGN.md 对应章节。
3. 文档只写「仍然为真的机制与取舍」；细节取证类内容归 protocol.md / 各 spec。
