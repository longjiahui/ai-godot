/**
 * ProjectService：壳 UI 的项目管理编排（/projects HTTP 面）。
 * 本类只做类型收窄与投影，不承载 gateway 业务；全局选中项目的 gateway 推送也在此单点。
 */

import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { GatewayClient } from '../gateway/client'
import type { GatewayManager } from '../gateway/manager'
import type {
  ProjectCreateOutcome,
  ProjectCreatePayload,
  ProjectInfo,
  ProjectPrecheck,
  TestRunResult
} from '../../shared/ipc'

export class ProjectService {
  constructor(private readonly gateway: GatewayManager) {}

  private async client(): Promise<GatewayClient> {
    return this.gateway.ensure()
  }

  async list(): Promise<ProjectInfo[]> {
    return (await this.client()).listProjects()
  }

  async create(payload: ProjectCreatePayload): Promise<ProjectCreateOutcome> {
    const outcome = await (await this.client()).createProject(payload)
    logger.info('project created', { kind: outcome.kind, id: outcome.project.id, path: outcome.project.path })
    return outcome
  }

  async update(payload: { projectId: string; name?: string; description?: string | null }): Promise<ProjectInfo> {
    const patch: { name?: string; description?: string | null } = {}
    if (payload.name !== undefined) patch.name = payload.name
    if (payload.description !== undefined) patch.description = payload.description
    return (await this.client()).updateProject(payload.projectId, patch)
  }

  async archive(projectId: string): Promise<ProjectInfo> {
    return (await this.client()).archiveProject(projectId)
  }

  async precheckRegisterDir(dir: string): Promise<ProjectPrecheck> {
    return (await this.client()).precheckRegisterDir(dir)
  }

  /** 全局选中项目推送（null = 清除）；返回 gateway 生效选中值。 */
  async select(projectId: string | null): Promise<string | null> {
    const effective = await (await this.client()).selectProject(projectId)
    logger.info('global selected project', { projectId: effective })
    return effective
  }

  async testRun(projectId: string): Promise<TestRunResult> {
    return (await this.client()).testRun(projectId)
  }

  /** 项目感知试玩的前置：解析项目路径（不存在 → 业务错误由 IPC 信封回传）。 */
  async resolveProjectPath(projectId: string): Promise<string> {
    const project = await (await this.client()).getProject(projectId)
    logger.info('play target resolved', { projectId, path: project.path })
    return project.path
  }
}
