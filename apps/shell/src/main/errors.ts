/** 业务错误基类：主进程所有可预期错误都在此抛出，由 IPC 包装层统一映射为响应信封。 */
export class ServiceError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ServiceError'
  }
}
