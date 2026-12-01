/**
 * HTTP API 契约模块（projects / selected-project / chat thread 面）：
 * - 请求体 zod schema（校验面；与 openapi.yml 对应，形状漂移由 gateway 集成测试 + 壳兼容测试拦截）
 * - 响应 DTO 类型 = openapi.yml 生成物（SSOT：apps/gateway/openapi.yml → src/http/generated/schema.d.ts），
 *   本文件不再手写形状，只做别名再导出（壳侧沿用 @anfogame/gateway/api 的导入路径）。
 */

import path from 'node:path'
import { z } from 'zod'
import type { components } from './generated/schema'

/** 展示描述：可空（null = 清空）；可选（缺省 = 不动，PATCH 语义）。 */
const descriptionField = z.string().max(500)

/** 创建/登记目标目录：必须绝对路径（相对路径无 cwd 语义）。 */
const dirField = z
  .string()
  .min(1)
  .refine((v) => path.isAbsolute(v), 'dir 必须是绝对路径')

/** 三模式创建体（判别 union）：模板 minimal-2d / 空项目 / 登记已有目录。 */
export const projectCreateBody = z
  .discriminatedUnion('mode', [
    z
      .object({
        mode: z.literal('template'),
        name: z.string().min(1).max(64),
        description: descriptionField.optional(),
        dir: dirField,
        template: z.literal('minimal-2d')
      })
      .strict(),
    z
      .object({
        mode: z.literal('empty'),
        name: z.string().min(1).max(64),
        description: descriptionField.optional(),
        dir: dirField
      })
      .strict(),
    z
      .object({
        mode: z.literal('register'),
        name: z.string().min(1).max(64).optional(),
        description: descriptionField.optional(),
        dir: dirField,
        injectPlugin: z.boolean()
      })
      .strict()
  ])

export const projectPatchBody = z
  .object({
    name: z.string().min(1).max(64).optional(),
    description: descriptionField.nullable().optional()
  })
  .strict()
  .refine((v) => v.name !== undefined || v.description !== undefined, '至少提供 name 或 description 之一')

export const selectedProjectBody = z
  .object({
    /** null = 清除全局选中（壳归档当前项目/回落未选中时推送） */
    projectId: z.string().min(1).nullable()
  })
  .strict()

export const chatThreadCreateBody = z
  .object({
    title: z.string().min(1).max(120).optional().describe('会话标题；缺省由壳取默认标题'),
    projectId: z.string().min(1).describe('所属项目 id（必须存在且未归档）')
  })
  .strict()

export const chatThreadSnapshotBody = z
  .object({
    /** AgentRuntimeStateSnapshot 全量 JSON；null = 清空快照 */
    snapshot: z.unknown()
  })
  .strict()

export const chatThreadPatchBody = z
  .object({
    title: z.string().min(1).max(120).optional().describe('新标题（非空）'),
    archived: z.literal(true).optional().describe('归档（软删标记；无解除归档面）')
  })
  .strict()
  .refine((v) => v.title !== undefined || v.archived !== undefined, '至少提供 title 或 archived 之一')

/** thread 元数据（列表面；不含快照）。SSOT = openapi.yml 生成物。 */
export type ChatThreadMetaDto = components['schemas']['ChatThreadMeta']

/** thread 详情（含解析后的快照对象；无快照为 null）。 */
export type ChatThreadDetailDto = components['schemas']['ChatThreadDetail']

export interface ChatThreadListDto {
  threads: components['schemas']['ChatThreadMeta'][]
}

/** 项目实体投影。SSOT = openapi.yml 生成物。 */
export type ProjectInfoDto = components['schemas']['ProjectInfo']

/** 创建结果（判别 union：created 含耗时统计 / registered 零复制）。 */
export type ProjectCreateOutcomeDto = components['schemas']['ProjectCreateOutcome']

/** 登记预检结果（只读探测，不改 fs）。 */
export type ProjectPrecheckDto = components['schemas']['ProjectPrecheck']
