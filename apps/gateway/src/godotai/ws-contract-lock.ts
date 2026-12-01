/**
 * WS 拨入面契约锁：handshake.ts 运行时校验类型 ↔ asyncapi.yml 契约生成物
 * （src/godotai/generated/ws-messages.d.ts，SSOT = apps/gateway/asyncapi.yml）。
 * 任何一侧单独漂移 → typecheck 红。CommandRequest/CommandResponse/事件帧为动态载荷
 * （editor_call 透传上游 op），不做静态锁；其校验面 = strictJsonParse + assertFiniteParams。
 */

import type { AuthHello, AuthResponse } from './handshake'
import type { AuthHello as SpecAuthHello, AuthResponse as SpecAuthResponse } from './generated/ws-messages'

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

const _lockAuthHello: AssertEqual<AuthHello, SpecAuthHello> = true
const _lockAuthResponse: AssertEqual<AuthResponse, SpecAuthResponse> = true
void _lockAuthHello
void _lockAuthResponse
