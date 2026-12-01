/**
 * This file was auto-generated from apps/gateway/asyncapi.yml（openapi 同款契约管线）。
 * Do not make direct changes to the file.
 */

/** WS 消息：握手① hello */
export interface AuthHello {
  type: "auth_hello";
  protocol_version: 2;
  /**
   * 32 随机字节的小写 hex
   */
  client_nonce: string;
}

/** WS 消息：握手② challenge */
/**
 * 字段集必须精确等于 6 键（extra="forbid"）
 */
export interface AuthChallenge {
  type: "auth_challenge";
  protocol_version: 2;
  /**
   * 32 随机字节的小写 hex
   */
  client_nonce: string;
  /**
   * 32 随机字节的小写 hex
   */
  server_nonce: string;
  server_version: "4.4.2";
  /**
   * 转录 HMAC（域 godot-ai-ws-v2/server-proof）
   */
  server_proof: string;
}

/** WS 消息：握手③ response */
/**
 * 字段集必须精确等于 12 键；proof 校验通过前元数据不披露
 */
export interface AuthResponse {
  type: "auth_response";
  protocol_version: 2;
  /**
   * 32 随机字节的小写 hex
   */
  client_nonce: string;
  /**
   * 32 随机字节的小写 hex
   */
  server_nonce: string;
  /**
   * 元数据绑定 HMAC（域 godot-ai-ws-v2/client-proof，11 值定序）
   */
  client_proof: string;
  /**
   * 形如 godot-ai@<16hex>；重复 4001 断开
   */
  session_id: string;
  /**
   * 需 ≥4.7（版本门在插件内）
   */
  godot_version: string;
  /**
   * 原串不规范化
   */
  project_path: string;
  plugin_version: string;
  readiness: "ready" | "importing" | "playing" | "no_scene";
  editor_pid: number;
  /**
   * 如 managed / external
   */
  server_launch_mode: string;
}

/** WS 消息：握手④ ack */
/**
 * 字段集必须精确等于 3 键；server_version 必须与 challenge 一致
 */
export interface HandshakeAck {
  type: "handshake_ack";
  protocol_version: 2;
  server_version: "4.4.2";
}

/** WS 消息：命令请求 */
export interface CommandRequest {
  /**
   * 服务端生成 uuid4().hex（32 小写 hex）；回包关联键
   */
  request_id: string;
  /**
   * 插件命令名（snake_case，契约 = 插件命令注册表）
   */
  command: string;
  /**
   * 处理器参数；缺省 {}；NaN/Infinity 必须发送前拒绝
   */
  params?: {
    [k: string]: unknown;
  };
}

/** WS 消息：命令响应 */
export interface CommandResponse {
  request_id: string;
  status: "ok" | "error";
  /**
   * 成功载荷；缺省 {}；deferred 命令由最终帧携带同一 request_id
   */
  data?: {
    [k: string]: unknown;
  };
  error?: null | {
    /**
     * 插件错误码全集（EDITOR_NOT_READY 子码只出现在 error.data.sub_code）：
     * INVALID_PARAMS / EDITED_SCENE_MISMATCH / EDITOR_NOT_READY / UNKNOWN_COMMAND / INTERNAL_ERROR /
     * DEFERRED_TIMEOUT / FILESYSTEM_DISCOVERY_FAILED / TRANSPORT_OUTCOME_UNKNOWN / TRANSPORT_OVERLOADED /
     * NEW_CLIENT_SESSION_REQUIRED / ATTACH_LOCK_TIMEOUT / ATTACH_LOCK_ERROR / ATTACH_RUNTIME_DIR_ERROR /
     * PORT_OCCUPIED / BACKEND_START_FAILED / BACKEND_START_TIMEOUT / EVAL_COMPILE_ERROR / EVAL_RUNTIME_ERROR /
     * EVAL_GAME_NOT_READY / EVAL_HUNG / EVAL_RESULT_TOO_LARGE / GAME_HELPER_TIMEOUT / NODE_NOT_FOUND /
     * RESOURCE_NOT_FOUND / PROPERTY_NOT_ON_CLASS / VALUE_OUT_OF_RANGE / WRONG_TYPE / MISSING_REQUIRED_PARAM /
     * CUSTOM_TOOL_NOT_UNDOABLE / CUSTOM_TOOL_DISABLED / TEST_RUN_TIMEOUT
     *
     */
    code: string;
    message: string;
    data?: {
      [k: string]: unknown;
    };
  };
  readiness: "ready" | "importing" | "playing" | "no_scene";
  /**
   * ≥0 固定计数键（如 run_seq/editor_ring）
   */
  error_watermark?: {
    [k: string]: number;
  };
}

/** WS 消息：插件事件 */
export interface PluginEvent {
  type: "event";
  event:
    | "scene_changed"
    | "play_state_changed"
    | "readiness_changed"
    | "custom_tools_changed"
    | "plugin_event"
    | "telemetry_opt_out";
  data: {
    [k: string]: unknown;
  };
}
