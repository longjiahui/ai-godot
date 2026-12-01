/**
 * HTTP API 契约模块（chat thread 面）：
 * - 请求体 zod schema（校验面；与 openapi.yml 对应，形状漂移由 gateway 集成测试 + 壳兼容测试拦截）
 * - 响应 DTO 类型 = openapi.yml 生成物（SSOT：apps/gateway/openapi.yml → src/http/generated/schema.d.ts），
 *   本文件不再手写形状，只做别名再导出（壳侧沿用 @anfogame/gateway/api 的导入路径）。
 */

import { z } from 'zod'
import type { components } from './generated/schema'

export const chatThreadCreateBody = z
  .object({
    title: z.string().min(1).max(120).optional().describe('会话标题；缺省由壳取默认标题')
  })
  .strict()

export const chatThreadSnapshotBody = z
  .object({
    /** AgentRuntimeStateSnapshot 全量 JSON；null = 清空快照 */
    snapshot: z.unknown()
  })
  .strict()

export const chatThreadRenameBody = z
  .object({
    title: z.string().min(1).max(120).describe('新标题（非空）')
  })
  .strict()

/** thread 元数据（列表面；不含快照）。SSOT = openapi.yml 生成物。 */
export type ChatThreadMetaDto = components['schemas']['ChatThreadMeta']

/** thread 详情（含解析后的快照对象；无快照为 null）。 */
export type ChatThreadDetailDto = components['schemas']['ChatThreadDetail']

export interface ChatThreadListDto {
  threads: components['schemas']['ChatThreadMeta'][]
}
