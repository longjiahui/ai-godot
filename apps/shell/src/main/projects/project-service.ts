/**
 * ProjectService：壳 UI 的项目管理编排（M3）。
 * 全部操作经 GatewayClient 走聚合工具面（同一审计管线，工具面仍是唯一入口）；
 * 本类只做类型收窄与投影，不承载 gateway 业务。
 */

import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { GatewayClient } from '../gateway/client'
import type { GatewayManager } from '../gateway/manager'
import type { ProjectCreateResult, ProjectInfo, TestRunResult } from '../../shared/ipc'

export class ProjectService {
  constructor(private readonly gateway: GatewayManager) {}

  private async client(): Promise<GatewayClient> {
    return this.gateway.ensure()
  }

  async list(): Promise<ProjectInfo[]> {
    return (await this.client()).listProjects()
  }

  async create(name: string, targetPath?: string): Promise<ProjectCreateResult> {
    return (await this.client()).createProject(name, targetPath)
  }

  async testRun(projectId: string): Promise<TestRunResult> {
    return (await this.client()).testRun(projectId)
  }

  /** 项目感知试玩的前置：解析项目路径（不存在 → 业务错误由 IPC 信封回传）。 */
  async resolveProjectPath(projectId: string): Promise<string> {
    const client = await this.client()
    const outcome = await client.callTool('project_info', { projectId }, null)
    if (!outcome.ok) {
      throw new ServiceError(outcome.errorCode ?? 'E_GATEWAY_UNREACHABLE', outcome.errorMessage ?? 'project_info 调用失败')
    }
    const rec = outcome.data
    if (typeof rec !== 'object' || rec === null || !('project' in rec)) {
      throw new ServiceError('E_GATEWAY_BAD_RESPONSE', 'project_info 返回缺 project 实体')
    }
    const project = (rec as { project: unknown })['project']
    if (typeof project !== 'object' || project === null || !('path' in project) || typeof (project as { path: unknown })['path'] !== 'string') {
      throw new ServiceError('E_GATEWAY_BAD_RESPONSE', 'project_info 返回的 project 实体缺 path')
    }
    const path = (project as { path: string })['path']
    logger.info('play target resolved', { projectId, path })
    return path
  }
}
