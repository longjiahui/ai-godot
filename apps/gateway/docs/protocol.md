# Gateway TS 实现协议规格：直连 GDScript 插件（替代 Python server 角色）

本文为「用 TypeScript 重写 Python server 角色」的精确协议规格。上游源码：`vendor/godot-ai/`（tag v4.4.2，MIT，hi-godot/godot-ai）。所有结论均带 `file:line` 引用（相对 `vendor/godot-ai/`）。双列引用时，`connection.gd` / `websocket.py` 分别是插件侧与 Python server 侧的权威实现；TS gateway 接管的是 **Python server 角色（WS listener）**。

---

## 1. WS 拓扑：谁 listen、谁 connect、端口发现

**插件（Godot 编辑器内）是 WebSocket 客户端；Python server / TS gateway 是 WebSocket 服务器。**

- 插件侧 `McpConnection` 是纯客户端："WebSocket transport to the Godot AI Python server. Only handles connect, reconnect, send, and receive"（`plugin/addons/godot_ai/connection.gd:5-7`）。连接 URL 硬编码 `ws://127.0.0.1:%d`（`plugin/addons/godot_ai/connection.gd:346-352`），重连时按最新 `ws_port` 重新拨号（`plugin/addons/godot_ai/connection.gd:40-46`）。
- 服务端只绑 `127.0.0.1`，`--allow-host` 不放宽 WS 端口（`src/godot_ai/transport/websocket.py:387-404`，注释明确 "Always loopback… Remote agents reach us over HTTP only"）。默认最大并发连接 32（`src/godot_ai/transport/websocket.py:44`）。

**默认端口与配置键**：

| 项 | 值 | 引用 |
|---|---|---|
| 默认 HTTP 端口 | 8000 | `plugin/addons/godot_ai/client_configurator.gd:41` |
| 默认 WS 端口 | 9500 | `plugin/addons/godot_ai/client_configurator.gd:42`；`src/godot_ai/transport/websocket.py:43` |
| HTTP 端口 EditorSetting 键 | `godot_ai/http_port` | `plugin/addons/godot_ai/utils/settings.gd:12` |
| WS 端口 EditorSetting 键 | `godot_ai/ws_port` | `plugin/addons/godot_ai/client_configurator.gd:51` |
| v4 端口对键 | `godot_ai/v4_endpoint_ports`（`{http_port, ws_port}`） | `plugin/addons/godot_ai/client_configurator.gd:52,105-116` |
| 端口范围 | 1024–65535 | `plugin/addons/godot_ai/client_configurator.gd:44-45` |
| PID 文件 | `user://godot_ai_server.pid` | `plugin/addons/godot_ai/utils/port_resolver.gd:11` |
| 启动失败报告 | `user://godot_ai_server_startup.json` | `plugin/addons/godot_ai/utils/port_resolver.gd:15` |
| Windows 保留端口规避 | `resolve_ws_port` 在 2048 跨度内顺延 | `plugin/addons/godot_ai/utils/port_resolver.gd:856-867` |

**Gateway 找端口的正确方式（capability record，不是端口文件本身）**：真正的"端口文件"是 **per-port capability record**，文件名编码 HTTP 端口：`http-<http_port>.json`（`plugin/addons/godot_ai/utils/transport_capability.gd:320-341`；`src/godot_ai/transport/capability.py:219-228`）。目录解析顺序（`src/godot_ai/transport/capability.py:141-173`；插件侧镜像 `plugin/addons/godot_ai/utils/transport_capability.gd:323-338`）：

1. `GODOT_AI_CAPABILITY_DIR` 环境变量 —— **Windows 上被显式拒绝**（`capability.py:143-145`；`transport_capability.gd:324-325`）；
2. Windows：`%LOCALAPPDATA%\godot-ai\capabilities\`；
3. macOS：`~/Library/Application Support/godot-ai/capabilities/`；
4. Linux：`$XDG_CONFIG_HOME/godot-ai/capabilities/`，Flatpak 共享宿主配置时改读 `HOST_XDG_CONFIG_HOME`（`transport_capability.gd:350-361`）。

record 内容为 `{version:1, http, websocket, instance_nonce}`（`transport_capability.gd:29-31`），**不含端口**。WS 端口通过带 `http` bearer 的 `GET /godot-ai/status` 获得（响应字段 `ws_port`，`src/godot_ai/server.py:726-731`），并用 `instance_id == instance_nonce` 校验占用者身份（`plugin/addons/godot_ai/utils/server_lifecycle.gd:1640-1646`）。因此 gateway 若**替换** Python server 角色，必须自己：(a) 生成并发布 capability record；(b) 在 HTTP 端口提供 bearer 鉴权的 `/godot-ai/status`；(c) 在 WS 端口 listen —— 插件生命周期只在「读到 record → bearer 探活 → 版本/端口匹配」之后才 `transport_ready` 授权连接（`server_lifecycle.gd:706-760`（adopt）、`1172-1270`（prove）→ `plugin.gd:1595-1602` `authorize_transport`）。否则插件永远 `connect_blocked`，不会拨号。

---

## 2. 消息信封：请求/响应精确 JSON 形状

全部为 **UTF-8 文本帧上的 JSON 对象**；服务端拒绝二进制帧（`websocket.py:240-241`），插件用 `get_string_from_utf8()` / `send_text`（`connection.gd:238,1187`）。

### 2.1 请求（gateway → 插件）

Pydantic 模型 `CommandRequest`（`src/godot_ai/protocol/envelope.py:63-68`）：

| 字段 | 类型 | 必选 | 说明 |
|---|---|---|---|
| `request_id` | string | 是（服务端自动生成 `uuid4().hex`，32 位小写 hex） | 回包关联键 |
| `command` | string | 是 | 插件命令名（snake_case，如 `create_node`；注册表 `plugin.gd:388-583`） |
| `params` | object | 否（缺省 `{}`） | 处理器参数；`NaN/Infinity` 必须在发送前拒绝（`envelope.py:39-60`；`godot_client/client.py:176-185`） |

插件侧入队校验：`request_id`/`command` 必须是 String、`params` 若存在必须是 Dictionary；否则按 malformed 回 `INVALID_PARAMS`（`connection.gd:714-733, 894-910`）。握手完成前，所有入站帧 ≤ 8 KiB（`connection.gd:26,737-739`；`websocket.py:47,242-243`），认证后命令上限 4 MiB（`websocket.py:48,504`）。

**完整请求示例**：

```json
{
  "request_id": "9f2c1a7e4b8d4f0aa1c2d3e4f5061728",
  "command": "create_node",
  "params": {
    "parent": "/root/Main",
    "node_type": "Sprite2D",
    "name": "Player"
  }
}
```

### 2.2 成功响应（插件 → gateway）

`CommandResponse`（`envelope.py:71-90`）：`request_id`(必) + `status: "ok"|"error"`(必) + `data`(缺省 `{}`) + `error`(null 或 ErrorDetail) + `readiness`(必，枚举 `ready|importing|playing|no_scene`，`envelope.py:35`) + `error_watermark`(可选，≤6 个固定计数键，`envelope.py:21-33`)。插件在 `_dispatch` 统一补 `request_id/status/readiness`（`plugin/addons/godot_ai/dispatcher.gd:298-321`），处理器约定成功返回 `{"data": ...}`、失败返回 `{"error": ...}`（`dispatcher.gd:363-386`，空/畸形结果转 `INTERNAL_ERROR`）。**每个响应信封都带 `readiness`**，服务端借此自愈会话缓存（`dispatcher.gd:312-320`；`websocket.py:646-651`）。

**成功响应示例**：

```json
{
  "request_id": "9f2c1a7e4b8d4f0aa1c2d3e4f5061728",
  "status": "ok",
  "data": { "path": "/root/Main/Player", "undoable": true },
  "readiness": "ready",
  "error_watermark": { "run_seq": 12, "editor_ring": 4 }
}
```

### 2.3 错误响应示例

错误体 `ErrorDetail = {code, message, data?}`（`envelope.py:85-90`；插件构造器 `plugin/addons/godot_ai/utils/error_codes.gd:137-138`）。带 #651 归因负载的 `EDITOR_NOT_READY`：

```json
{
  "request_id": "9f2c1a7e4b8d4f0aa1c2d3e4f5061728",
  "status": "error",
  "readiness": "importing",
  "error": {
    "code": "EDITOR_NOT_READY",
    "message": "Editor is importing resources; write refused",
    "data": { "sub_code": "EDITOR_IMPORTING", "retryable": true }
  }
}
```

`sub_code` **只能**出现在 `error.data.sub_code`，顶层 `error.code` 冻结为 `EDITOR_NOT_READY`（`error_codes.gd:106-128`；`src/godot_ai/protocol/errors.py:88-114`）。

### 2.4 错误码枚举

插件侧权威定义 `plugin/addons/godot_ai/utils/error_codes.gd:23-133`（与 `src/godot_ai/protocol/errors.py:6-85` 镜像，需保持同步）：

`INVALID_PARAMS` `EDITED_SCENE_MISMATCH` `EDITOR_NOT_READY` `UNKNOWN_COMMAND` `INTERNAL_ERROR` `DEFERRED_TIMEOUT` `FILESYSTEM_DISCOVERY_FAILED` `TRANSPORT_OUTCOME_UNKNOWN` `TRANSPORT_OVERLOADED` `NEW_CLIENT_SESSION_REQUIRED` `ATTACH_LOCK_TIMEOUT` `ATTACH_LOCK_ERROR` `ATTACH_RUNTIME_DIR_ERROR` `PORT_OCCUPIED` `BACKEND_START_FAILED` `BACKEND_START_TIMEOUT` `EVAL_COMPILE_ERROR` `EVAL_RUNTIME_ERROR` `EVAL_GAME_NOT_READY` `EVAL_HUNG` `EVAL_RESULT_TOO_LARGE` `GAME_HELPER_TIMEOUT` `NODE_NOT_FOUND` `RESOURCE_NOT_FOUND` `PROPERTY_NOT_ON_CLASS` `VALUE_OUT_OF_RANGE` `WRONG_TYPE` `MISSING_REQUIRED_PARAM` `CUSTOM_TOOL_NOT_UNDOABLE` `CUSTOM_TOOL_DISABLED` `TEST_RUN_TIMEOUT`（Python 侧另有 `SESSION_NOT_FOUND`/`PLUGIN_DISCONNECTED`，`errors.py:9,13`）。`EDITOR_NOT_READY` 子码：`EDITOR_IMPORTING/EDITOR_PLAYING/EDITOR_NO_SCENE/EDITOR_GAME_NOT_RUNNING/EDITOR_VIEWPORT_UNAVAILABLE/EDITOR_VIEWPORT_NOT_3D/EDITOR_VIEWPORT_EMPTY/EDITOR_UNAVAILABLE/EDITOR_TEST_RUNNING`（`error_codes.gd:116-128`）。

### 2.5 事件帧（插件 → gateway，非命令响应）

`{"type":"event","event":<name>,"data":{...}}`（`connection.gd:914-915`）。已知事件：`scene_changed`、`play_state_changed`、`readiness_changed`（`connection.gd:1117-1142`）、`custom_tools_changed`（`plugin.gd:1910-1931`）、`plugin_event`、`telemetry_opt_out`（`websocket.py:727-811`）。运行时状态不进握手信封（`docs/plugin-architecture.md:602`）。

**readiness_changed 频度（实机坑，2026-12-02）**：`readiness` 每帧边沿检测 `EditorFileSystem.is_scanning()`（`connection.gd:1106-1142`，get_readiness）；编辑器**每次文件系统扫描都会翻转 importing→ready**（上游 #626 已知，插件侧控制台回显为 ring-buffer only）。扫描调度源之一是 EditorSetting `interface/editor/behavior/import_resources_when_unfocused`：开启后编辑器失焦期间每 ~0.5s `scan_changes()` 一次（godotengine/godot#94188「每秒两次轮询」；默认关闭，原提交 ed54096）——**headless 编辑器永远失焦，该轮询永久运行**，实测产生 ~497ms 周期的 readiness_changed 事件对（空闲 30s 约 60 条）。该设置无 env/CLI 覆盖（未知 CLI 参数被引擎静默忽略），gateway 的对策是 spawn 编辑器时**隔离 APPDATA** 到 `%LOCALAPPDATA%\anfogame\editor-data\<projectId>` 并从全局 editor_settings 复制补丁副本强制该键为 false（`supervisor.ts::prepareIsolatedEditorData`，见 supervisor 头注释）；gateway 侧对事件帧只记 debug 日志（`session.ts`），不作为 info 级可观测面。

### 2.6 Deferred 响应

长耗时命令（游戏截图、game_eval、`run_project` 等）处理器返回 `{"_deferred": true}` 哨兵，`tick()` 不自动回包；回包由 `send_deferred_response(request_id, payload)` 推送并补 `status/readiness`（`connection.gd:921-940`；`dispatcher.gd:246,298-307`）。超时表 `DEFERRED_TIMEOUT_MS_BY_COMMAND`（`dispatcher.gd:35-51`，如 `take_screenshot` 30s、`run_project` 6s、`scan_filesystem` 30s），默认 4500ms；超时回 `DEFERRED_TIMEOUT`（`dispatcher.gd:462-494`）。**gateway 必须按 request_id 维护 pending 表并在超时后作废。**

---

## 3. Capability / HMAC 握手（v4 protocol 2）

### 3.1 密钥来源

- **HMAC key = websocket capability**：32 字节、64 个小写 hex 字符的字符串，HMAC 时以该 hex 字符串的 ASCII/UTF-8 字节作 key（`websocket.py:77,108-115`；`connection.gd:828-836`）。
- key 的来源是 **capability record 文件**（见 §1）：插件由生命周期从 `http-<http_port>.json` 读出后经 `authorize_transport` 注入 `connection.auth_token`，"It never crosses the wire or enters EditorSettings"（`connection.gd:47-51,297-306`）。gateway（作为 record 的发布方）自行生成这对密钥：`http` 为 32–128 字符 URL-safe 令牌（`transport_capability.gd:218-230`），`websocket` 为 64 位小写 hex（`websocket.py:365-366`），另有 `instance_nonce` 32 位 hex；`http != websocket`（`transport_capability.gd:96-99`）。record 文件写入用 `write_capabilities`（`capability.py:557`）；插件侧读取校验极严：≤1024 字节、纯 ASCII、**含 `\` 即拒绝**、四个键各恰好出现一次、`version==1`（`transport_capability.gd:63-104`）。⇒ gateway 写 record 时**不得转义、不得带多余键**。
- **gateway 需要的每个字段从哪来**：全部由 gateway 自己生成/自己落盘 —— 无需 env 或外部文件；`GODOT_AI_HTTP_CAPABILITY` / `GODOT_AI_WS_TOKEN`（注意变量名是 TOKEN，`capability.py:18-20`）仅是启动外部 server 时的注入通道；`GODOT_AI_CAPABILITY_DIR` 只改 POSIX 目录。

### 3.2 消息顺序与形状（四步）

1. **插件 → 服务端 `auth_hello`**（无元数据）：`{"type":"auth_hello","protocol_version":2,"client_nonce":"<64 lower hex>"}`；nonce 为 `Crypto` 32 随机字节 hex（`connection.gd:590-612`；`envelope.py:93-101`）。服务端无 capability 时直接 4003 关闭（`websocket.py:449-453`）。
2. **服务端 → 插件 `auth_challenge`**（**字段集必须精确等于 6 键**，`connection.gd:622-638` 的 `_has_exact_keys`；`envelope.py` 模型 `extra="forbid"`）：

```json
{"type":"auth_challenge","protocol_version":2,
 "client_nonce":"<回显>","server_nonce":"<64 lower hex>",
 "server_version":"4.4.2","server_proof":"<transcript HMAC hex>"}
```

   服务端实现 `websocket.py:455-473`。
3. **插件 → 服务端 `auth_response`**（仅在验证 `server_proof` 后，才披露元数据；12 键精确集，`connection.gd:662-706`）：

```json
{"type":"auth_response","protocol_version":2,
 "client_nonce":"…","server_nonce":"…","client_proof":"<metadata-bound HMAC>",
 "session_id":"godot-ai@7f9c3a10d8e426b1","godot_version":"4.7-stable (official)",
 "project_path":"C:/path/to/project","plugin_version":"4.4.2",
 "readiness":"ready","editor_pid":12345,"server_launch_mode":"managed"}
```

   服务端校验 nonce 回显 + `client_proof`（`hmac.compare_digest`）+ Godot ≥4.7（`websocket.py:474-498`）。验证通过才把对端 parser 上限从 8 KiB 提到 4 MiB（`websocket.py:500-504`）。
4. **服务端 → 插件 `handshake_ack`**（3 键精确集；`server_version` 必须与 challenge 一致，`connection.gd:763-786`）：

```json
{"type":"handshake_ack","protocol_version":2,"server_version":"4.4.2"}
```

   服务端**先 reserve 会话再发 ACK**，ACK 发送成功后才 publish peer（`websocket.py:517-553`）。

### 3.3 HMAC 精确算法（两侧逐字节一致）

```
message = domain_utf8_bytes
for value in values:
    encoded = str(value).utf8_bytes          # int → 十进制字符串（"2"、"12345"）
    message += b"\n" + ascii(str(len(encoded))) + b":" + encoded   # 长度是 UTF-8 字节数
proof = lower_hex( HMAC-SHA256( key = capability_hex_string_ascii_bytes, message ) )
```

实现：`websocket.py:83-115`（`_proof_message`/`_hmac_proof`）与 `connection.gd:819-836`。长度前缀是**字节数**且为 ASCII 十进制（含换行 `\n` 与冒号 `:` 分隔符）；域串：

- server proof：domain `"godot-ai-ws-v2/server-proof"`，values `(protocol_version=2, client_nonce, server_nonce, server_version)`（`connection.gd:30,839-849`；`websocket.py:78,118-131`）。
- client proof：domain `"godot-ai-ws-v2/client-proof"`，values `(2, client_nonce, server_nonce, server_version, session_id, godot_version, project_path, plugin_version, readiness, editor_pid, server_launch_mode)` —— 顺序固定（`connection.gd:31,852-881`；`websocket.py:79,134-166`）。
- 比较用常数时间比较（`connection.gd:646,884-891`；`websocket.py:492`）。

### 3.4 fail-closed 条件（任一命中即关连接）

协议版本 ≠2（close 4002）；缺/错 capability（4003）；challenge/ack 键集不精确、nonce 回显不一致、proof 错（4003）；握手帧 >8 KiB（4002/1009）；**重复 JSON 键**（服务端 `object_pairs_hook` 拒绝，`websocket.py:203-221`）与非有限 JSON 常量（`websocket.py:212-221`）；Godot <4.7（4002，`websocket.py:80,96-105,494-498`）；session_id 重复（close 4001，`websocket.py:521-537`）；握手 5 秒超时（插件 `connection.gd:25,141-147`；服务端 `websocket.py:46,224-228`，超时 1008）；无 tokenless/降级/协议 1 回退（`docs/server-lifecycle.md:203-206`、`docs/plugin-architecture.md:490-495`）。

---

## 4. headless 门控

**检查点**：`plugin.gd::_continue_enter_tree_after_update_barrier` 在 `_enter_tree` 内于导出插件注册之后调用 `_mcp_disabled_for_headless_launch()`，命中即 `print("MCP | plugin disabled in headless mode")` 并提前 return（`plugin/addons/godot_ai/plugin.gd:251-260`）；`_enable_plugin` 同样门控（`plugin.gd:1281-1284`）。

**完整判定**（`plugin.gd:1287-1310`）：

```
disabled = NOT truthy(GODOT_AI_ALLOW_HEADLESS)
           AND ( cmdline 含 --headless
                 或 --display-driver headless / --display-driver=headless
                 或 DisplayServer.get_name() == "headless" )
```

- `truthy` = 值 ∈ {`1`,`true`,`yes`,`on`}，大小写不敏感、去空白（`plugin/addons/godot_ai/utils/settings.gd:39-45`）。
- 因此 **headless 编辑器启动插件的唯一额外条件就是 env `GODOT_AI_ALLOW_HEADLESS=1`**（不需要其它参数）；上游文档同口径："Normal headless launches return before server composition. Set `GODOT_AI_ALLOW_HEADLESS=1` only for intentional CI/editor sessions"（`docs/server-lifecycle.md:259-266`）。
- 顺序注意：Godot **4.7+ 版本门在前**，4.5/4.6 连 lifecycle 都不构造（`plugin.gd:17-20,176-185,1472-1475`；`docs/server-lifecycle.md:263-266`）。

**推荐启动命令行**（Windows PowerShell）：

```powershell
$env:GODOT_AI_ALLOW_HEADLESS = "1"
godot --headless --editor --path C:\path\to\project
```

headless 会话的副作用：视口/游戏截图类工具产空图（见 §7），MCP 写入 `.gd` 的解析诊断只走每写响应的 `diagnostics` 字段而不进错误铃（`docs/TOOLS.md:188-219`）。

---

## 5. 版本协商（server_version vs plugin_version）

- 机制：生命周期启动时把 **插件自身版本** 捕获为 `expected_version`（`plugin.gd:1442`；`server_lifecycle.gd:125,138`）。服务端在 challenge/ACK 里公布 `server_version`；握手完成后插件回调 `_lifecycle.transport_authenticated(_connection.server_version)`（`plugin.gd:1939-1943`），lifecycle 用 `ServerVersionCheck.evaluate(actual, expected)` 判定 —— **精确字符串相等才算兼容**（`plugin/addons/godot_ai/utils/server_version_check.gd:57-64`），不等则 BLOCKED "Server vX does not match plugin vY. Choose Replace to continue."（`server_lifecycle.gd:290-309`）。
- 采纳/证明路径同样要求：bearer 探活返回的 `server_version`（响应键 `server_version`，`server.py:729`；解析 `server_lifecycle.gd:1620-1624`）与 `expected_version` 相等且 `ws_port` 匹配（`server_lifecycle.gd:725,1186-1187`）。
- `is_older_same_major` / `compare`（`server_version_check.gd:29-54`）只用于「更新后是否允许自动替换旧 server」的策略判断，不是握手门。
- **gateway 要发什么**：`server_version` 是 gateway 自己声明的字符串。由于 `auth_response.plugin_version` 在 challenge **之后**才到达，gateway 无法在 challenge 前自适应；实践建议：把默认 `server_version` 配置为所配套插件的精确版本（如 `4.4.2`），并从 `auth_response.plugin_version` 读到不一致时**主动断开→以正确版本重新监听/重试**（插件侧表现是握手成功但 lifecycle BLOCKED，插件不会崩溃；`server_lifecycle.gd:298-309`）。附带约束：`plugin_version`/`godot_version` 为 1–64 字符 token（`envelope.py:16,114,116`），`server_version` 经插件 `_is_bounded_text(...,64)` 校验（`connection.gd:636`）。

---

## 6. 心跳 / 保活

- **协议内无应用层 ping/pong**。保活 = WebSocket 协议层 ping，由服务端（`websockets` 库）发起：`ping_interval=20s`、`pong 超时 60s`（超时以 close 1011 "keepalive ping timeout" 关会话），显式设定并锁定（`websocket.py:50-66,414-416`）。
- 插件只能靠主线程 `_process → WebSocketPeer.poll()` 自动回 pong（`connection.gd:121-128`）；测试跑等独占同步运行期间，插件在测试间调用 `service_transport_during_exclusive_run` 喂心跳，并带 2048 包洪泛上限（超限 close 1013）（`connection.gd:946-1004`；`docs/server-lifecycle.md` 保持）。
- 对端**任意**入站消息都会刷新 `last_seen` 心跳（`websocket.py:563-566`）。会话掉线的重连退避 `[1,2,4,8,16,30,60]s`（`connection.gd:9`）；lifecycle 侧端点丢失恢复退避 `[1,2,4,8,16]s`、稳定 60s 重置预算（`server_lifecycle.gd:60-61`）。
- **gateway（替代 server）应当**：作为 WS listener 以 ≤20s 间隔向插件发 ping、60s 无 pong 关闭；禁用压缩 `compression=None`（`websocket.py:416`）；不要引入任何 tokenless/降级路径。

---

## 7. 工具面（docs/TOOLS.md 全量清单）

工具面 = **4 个常驻核心 + 15 个 deferred 顶层动词 + 28 个 `<domain>_manage` rollup = 47**（`plugin/addons/godot_ai/tool_catalog.gd:18-68`，`total_tool_count` 同文件 84-88；AGENTS.md "47 tools: 19 named + 28 rollups"；`docs/TOOLS.md:3` 头部写 46 为旧口径，正文表与 catalog 一致）。**注意：rollup/批处理内部用的是插件命令名（`create_node` 等），不是 MCP 工具名**（`docs/TOOLS.md:8-11`）；插件命令注册表：`plugin.gd:388-583`。

**常驻核心**（`docs/TOOLS.md:15-21`；`tool_catalog.gd:18-23`）：
- `editor_state` — 编辑器版本/项目/当前场景/就绪/运行状态与游戏存活
- `scene_get_hierarchy` — 分页场景树遍历
- `node_get_properties` — 节点全属性快照
- `session_activate` — 固定后续调用到某个已连编辑器

**顶层动词**（`docs/TOOLS.md:24-36`）：
- `batch_execute` — 原子批量执行插件命令（首错回滚，内部用插件命令名）
- `node_create` / `node_set_property` / `node_find` — 建节点 / 写属性 / 搜索节点
- `scene_open` / `scene_save` — 打开/保存场景
- `script_create` / `script_attach` / `script_patch` — 建 `.gd`/`.cs`、挂到节点、锚点改写（GDScript 全量校验；C# 仅文本，`TOOLS.md:221-254`）
- `project_run` — 运行项目并等游戏存活（默认 autosave 会把内存场景改动落盘，`TOOLS.md:30,69-90`）
- `test_run` — 在编辑器内跑 GDScript 测试套件（`TOOLS.md:31`）
- `logs_read` — 读 plugin/game/editor/合并日志缓冲（editor 源含解析错误与 Debugger Errors 行）
- `editor_screenshot` — 截编辑器 3D/2D 视口、cinematic 相机渲染、运行游戏帧缓冲
- `editor_reload_plugin` — 重载插件并等重连
- `animation_create` — 建动画剪辑（自动补 AnimationPlayer+库）

**Rollup 清单**（`docs/TOOLS.md:275-304`，照抄）：
`scene_manage`(create/save_as/close/get_roots)、`node_manage`(get_children/get_groups/delete/duplicate/rename/move/reparent/set_editable_children/add_to_group/remove_from_group)、`script_manage`(read/detach/find_symbols)、`project_manage`(stop/settings_get/settings_set/set_main_scene)、`editor_manage`(state/selection_get/selection_set/monitors_get/quit/logs_clear/game_eval)、`session_manage`(list)、`test_manage`(results_get)、`animation_manage`(tree_point_add/tree_point_set/tree_point_remove/tree_create/tree_get/tree_node_add/tree_node_remove/tree_node_set/tree_connect/tree_disconnect/tree_transition_add/tree_transition_set/tree_transition_remove/library_add/library_remove/library_list/player_create/delete/validate/add_property_track/add_method_track/set_autoplay/play/stop/list/get/create_simple/preset_fade/preset_slide/preset_shake/preset_pulse)、`material_manage`(create/set_param/set_shader_param/get/list/assign/apply_to_node/apply_preset/visual_shader_create_graph/visual_shader_get/visual_shader_node_catalog/visual_shader_edit/shader_create/shader_get/shader_validate/shader_patch)、`audio_manage`(bus_list/bus_add/bus_remove/bus_set/bus_effect_add/bus_effect_set/bus_effect_remove/bus_layout_save/player_create/player_set_stream/player_set_playback/play/stop/list)、`particle_manage`(create/set_main/set_process/set_draw_pass/restart/get/apply_preset)、`camera_manage`(create/configure/set_limits_2d/set_damping_2d/follow_2d/get/list/apply_preset)、`signal_manage`(list/connect/disconnect)、`input_map_manage`(list/add_action/ensure_action/remove_action/bind_event/ensure_binding)、`game_manage`(get_scene_tree/get_node_info/get_ui_elements/suspend/resume/next_frame/debug_status/input_key/input_mouse/input_gamepad/input_action/input_sequence/input_state)、`autoload_manage`(list/add/remove)、`filesystem_manage`(read_text/write_text/import_get/import_set/reimport/scan/search/move/rename/remove)、`theme_manage`(create/set_color/set_constant/set_font_size/set_stylebox_flat/set_stylebox_texture/set_font/set_icon/stylebox_override/apply)、`ui_manage`(set_anchor_preset/set_text/set_richtext/build_layout/draw_recipe)、`resource_manage`(search/load/inspect/assign/get_info/create/set_properties/sprite_frames_create/curve_set_points/environment_create/physics_shape_autofit/physics_shape_generate/gradient_texture_create/noise_texture_create)、`api_manage`(get_class)、`client_manage`(status/configure/remove)、`tilemap_manage`(tilemap_set_cell/tilemap_set_cells_rect/tilemap_clear/tilemap_get_cells)、`tileset_manage`(tileset_create_atlas/tileset_get_atlas_tiles/tileset_get_atlas_image)、`gridmap_manage`(gridmap_set_item/gridmap_fill/gridmap_clear/gridmap_get_used_cells/gridmap_list_library_items)、`navigation_manage`(bake/path_get)、`csg_manage`(csg_create/csg_set_operation)、`custom_manage`(list/invoke)。

**游戏生成核心流推荐映射**：
- 建场景 → `scene_manage(op="create"/"save_as")`；**加节点** → `node_create` + `node_set_property`（批量用 `batch_execute`）；**挂脚本** → `script_create` → `script_attach`（诊断看每写响应 `diagnostics`）；**保存** → `scene_save`；**编辑器状态** → `editor_state`（`game_status.status` 判活）；**运行游戏** → `project_run`（停止 `project_manage(op="stop")`）；**截图** → `editor_screenshot`；测试 → `test_run`/`test_manage(op="results_get")`。

**依赖真渲染器、headless 下不可用/产空的**：`editor_screenshot` 全部来源（viewport/viewport_2d/cinematic/game）——headless 下 `force_draw` 无输出、返回空图错误（`plugin/addons/godot_ai/handlers/editor_handler.gd:505,597-601,642,667,775,910-913`）；游戏帧捕获还需 `_mcp_game_helper` autoload 与已渲染帧，headless 游戏回 "Root viewport has no texture (headless?)"（`plugin/addons/godot_ai/runtime/game_helper.gd:364`；`docs/TOOLS.md:77-80` `no_helper` 态）。headless 会话可靠的错误通道是每写 `diagnostics` 字段而非错误铃（`docs/TOOLS.md:188-219`）。

---

## 8. 对 gateway TS 实现的具体建议

### 8.1 连接生命周期（gateway = HTTP+WS listener）

1. **生成 capabilities**：`http`(32–128 URL-safe) + `websocket`(64 lower hex) + `instance_nonce`(32 hex)；`http != websocket`（§3.1 引用）。
2. **落盘 record**：写 `<capdir>/http-<http_port>.json`，四键、无转义、≤1024B（§1/§3.1）。Windows 上**不要**自建带严格 DACL 的目录 —— 插件会预建并探针（#988，`transport_capability.gd:251-266`）；POSIX 目录 0o700（`capability.py:423-435,512-513`）。
3. **HTTP 侧**：绑 `127.0.0.1:http_port`，`GET /godot-ai/status` 校验 `Authorization: Bearer <http>`（插件探活带 `Authorization: Bearer %s` 头，`server_lifecycle.gd:1578-1582`；服务端鉴权中间件 `server.py:157`），返回 `{name:"godot-ai", server_version, ws_port, instance_id, ...}` 且响应 ≤8 KiB（`server_lifecycle.gd:46,68`；`server.py:720-761`）。`instance_id` 必须等于 record 的 `instance_nonce`（`server_lifecycle.gd:1640-1646`）。端口被占时按插件口径等价阻塞（先查 WS 端口也占用 → `ws_occupied`，`docs/server-lifecycle.md:96-101,171-175`）。
4. **WS 侧**：绑 `127.0.0.1:ws_port`（仅 IPv4 回环，`websocket.py:387-404`），等插件拨号（退避最长 60s，`connection.gd:9`）→ 5s 内完成四步握手（§3.2）→ reserve/publish 会话 → **就绪判定 = `handshake_ack` 发送成功且会话已 publish**（`websocket.py:517-553`）；插件侧等价判据是 `handshake_complete`（`connection.gd:258-259`）。重复 `session_id` 以 close 4001 拒绝并提示详情（`websocket.py:521-537`）。
5. 会话表单条记录持有 peer 与 pending-future；响应结算绑定「发起命令的 peer + request 预约」，陌生/顶替 peer 不得改快照（`docs/plugin-architecture.md:501-504`）。

### 8.2 单飞/并发约束

- **插件主线程天然串行**：命令入队后由 `_process` 内 4ms 帧预算逐条分发（`dispatcher.gd:249-274`；架构规则 `docs/plugin-architecture.md:151-179`），单 tick 最多排空 32 包、peer 队列 64 包（`connection.gd:22-23`）。
- **服务端 pending 上限**：per-peer 32、全表 128，超限抛 `TRANSPORT_OVERLOADED`（`sessions/registry.py:138-139,301-312`；`client.py:248-259`）。⇒ TS gateway 应把并发上限压在 32/连接，或对写操作做应用层串行队列。
- `client_mutation_lock` **与 WS 命令无关**：它是插件替用户改 MCP 客户端配置时的磁盘互斥锁（`plugin/addons/godot_ai/utils/client_mutation_lock.gd:5-14`）；`client_job_owner` 是插件内部客户端工作线程 owner。二者不要求你的命令流串行。
- 测试独占运行期间到达的命令**立即拒绝**（不缓冲）为 `EDITOR_NOT_READY` + `data.sub_code=EDITOR_TEST_RUNNING`（retryable），避免陈旧重放（`connection.gd:1040-1084`；`error_codes.gd:124-128`）。gateway 应原样透传该语义。
- 每命令超时建议**区分发送腿/响应腿**：发送腿超时 = 请求可能已完整写入、插件稍后仍会执行 —— **不要盲目重试变更类命令**（`websocket.py:827-860`）。

### 8.3 断线语义

- 插件断线即丢弃 **queued-but-unexecuted 命令**与 deferred 簿记（#712，`connection.gd:314-333`）→ gateway 断开时应对应 fail 所有 in-flight future。
- 会话重连用同一 `session_id` 会被 4001 拒绝；插件只在「4001 + server 已验证 + 握手未完成」时才换新 id（`connection.gd:1312-1324`）→ gateway 端删除旧表项要先行于接受重连（`websocket.py:683-695`）。
- 插件重连成功后会重放 `custom_tools_changed`（`plugin.gd:1934-1945`）并重发非默认场景/播放状态事件（`connection.gd:779-786`）。
- 编解码失败的单帧不应拆会话：JSON/UTF-8 解析失败仅丢帧告警（`websocket.py:568-594`）；格式错误但带 `request_id` 的响应应把对应 future 置为 `MALFORMED_EDITOR_RESPONSE` 错误（`websocket.py:601-629`；子码 `errors.py:117-119`）。

---

## 9. 上游 test 工具（test_handler.gd / testing/test_runner.gd）

- **op 与映射**：MCP `test_run` → 插件命令 `run_tests`（Python 侧附 `timeout_budget_sec=300.0` 并以同一 300s 超时 await，`src/godot_ai/handlers/testing.py:11-32`；常量 `src/godot_ai/protocol/timeouts.py:7`）；`test_manage(op="results_get")` → `get_test_results`（`testing.py:35-39`）。插件注册：`plugin.gd:466-467`。
- **执行方式**：测试跑在**编辑器进程内**。发现 `res://tests/test_*.gd` 且为 `McpTestSuite` 子类的脚本（`plugin/addons/godot_ai/handlers/test_handler.gd:311-364`），逐套件执行；服务端传入的 `timeout_budget_sec` 被钳制到 [30,3600]、缺省 110s，中止上限 = budget−10s 以保证部分结果赶在服务端超时前回包（`test_handler.gd:23-34,262-273`）；测试间与发现期检查点调用 `McpConnection.exclusive_run_checkpoint` 喂 WS 心跳（`test_handler.gd:367-373`；`connection.gd:981-1027`）。超时回 `TEST_RUN_TIMEOUT` 且 `error.data` 带部分结果（`test_handler.gd:215-236`；`error_codes.gd:130-133`）；每次响应附 `cache_warning`（preload 缓存可能陈旧，`test_handler.gd:17-21`）。
- **gateway 取舍**：`run_tests` 就是一条普通 WS 命令，**可以直接借用**（推荐）：gateway 发 `{"command":"run_tests","params":{..., "timeout_budget_sec":300}}` 并以 >budget 的超时等待；无需自 spawn Godot。自 spawn Godot 更适合导入/冒烟类 CI 检查 —— 但注意 headless 下插件默认禁用（§4），且编辑器内运行能访问真实编辑器上下文与 `edited_scene` 归因（`test_handler.gd:276-295`）；上游也明确 test_run 有依赖陈旧缓存警告，改依赖后需重启编辑器再验证（`docs/TOOLS.md:509-514`）。测试期间 gateway 必须接受其它命令被 `EDITOR_TEST_RUNNING` 拒绝（§8.2）。

---

## 10. TS 实现坑点清单（编码/字节序/分包/大小写）

1. **全部文本帧 UTF-8**：服务端拒二进制帧（`websocket.py:240-241`）；无字节序问题（所有多字节值都是 hex/十进制文本），无子协议、无压缩（`websocket.py:416`）。分包无需关心：WS 帧即消息边界。
2. **HMAC 转录的长度前缀是 UTF-8 字节数**（不是字符数），ASCII 十进制，格式 `\n<len>:<value>`；int 用十进制字符串（`"2"`）；project_path 必须按收到的原串参与 HMAC（Windows 下 Godot 给的是正斜杠路径，`connection.gd:664`），**不得再规范化**（`websocket.py:83-93`）。
3. **key 是 hex 字符串本身的 ASCII 字节**（64 字节 ASCII），不是 hex 解码后的 32 字节（`websocket.py:112`；`connection.gd:832`）。
4. **重复 JSON 键被服务端拒绝**、非有限常量被拒（`websocket.py:203-221`）；而 JS `JSON.parse` 对重复键静默取后者、`JSON.stringify` 会把 `NaN/Infinity` 静默变 `null` —— gateway 必须在序列化前自行校验 params 无非有限数（对齐 `client.py:176-185`）。
5. **握手帧键集是精确集合**：challenge 6 键、auth_response 12 键、ack 3 键，多一键即 fail（`connection.gd:622-638,763-774`；模型 `extra="forbid"`，`envelope.py:96,106`）。
6. **大小写**：所有字段名 snake_case（`request_id`、`client_nonce`…）；readiness、proof、nonce 全小写；插件命令名 snake_case；capability record 要求 `websocket`/`instance_nonce` 小写 hex、record 内不得出现 `\`（`transport_capability.gd:73,96-99`）。
7. **帧预算**：预认证 8 KiB（两侧同时 enforcement，`connection.gd:26,737-739`；`websocket.py:47`）→ 认证后 4 MiB（`websocket.py:48,504`）；插件出站背压 4 MiB，超限回 `INTERNAL_ERROR` 背压错误（`connection.gd:16,1248-1275`）——截图等大回包要预设 max_resolution/`include_image=false` 策略。
8. **deferred 语义**：`{"_deferred": true}` 哨兵 + `params._request_id` 注入（复制字典，不污染原命令，`dispatcher.gd:281-286`）；`batch_execute` 内禁止 deferred/reload（`docs/server-lifecycle.md:279-282`）。
9. **`request_id` 由 gateway 生成**：`uuid4().hex` 风格 32 位小写 hex（`envelope.py:66`）；插件原样回显。
10. **版本门是字符串精确相等**（§5）：`server_version` 一字之差 → 插件 lifecycle BLOCKED。
11. **Windows capability 目录不可用 env 覆盖**（被显式拒绝，`capability.py:143-145`），gateway 在 Windows 上必须写 `%LOCALAPPDATA%` 固定路径。
