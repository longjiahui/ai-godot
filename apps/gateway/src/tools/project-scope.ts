/**
 * 工具目标项目解析：projectId 可选参数的缺省语义单点。
 * 解析顺序 = 显式入参 > gateway 全局选中项目；两者皆无 → E_PROJECT_NOT_SELECTED（fail-fast）。
 * editor_start / test_run 共用；editor_call 等作用于当前看护编辑器的工具不走此路径。
 */

import { ErrorCode, GatewayError } from '../errors'
import type { ToolContext } from './registry'

export function resolveToolProjectId(ctx: ToolContext, explicit: string | undefined | null): string {
  if (explicit !== undefined && explicit !== null && explicit !== '') return explicit
  const selected = ctx.selectedProjectId
  if (selected === null || selected === '') {
    throw new GatewayError(
      ErrorCode.ProjectNotSelected,
      '未指定 projectId 且 gateway 无全局选中项目（壳经 PUT /selected-project 设置后可用缺省）'
    )
  }
  return selected
}

/** ToolDef.projectIdFrom：显式 projectId 优先，缺省回落选中项目（session 记账绑定用）。 */
export function projectScopeFrom(args: unknown, ctx: ToolContext): string | null {
  const explicit =
    typeof args === 'object' && args !== null && typeof (args as Record<string, unknown>)['projectId'] === 'string'
      ? ((args as Record<string, unknown>)['projectId'] as string)
      : undefined
  if (explicit !== undefined && explicit !== '') return explicit
  return ctx.selectedProjectId
}
