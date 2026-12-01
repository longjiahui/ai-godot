/**
 * posthog-node 的构建期 stub（main 段 alias）：
 * @cline/core 将 posthog-node 声明为 optional peer（遥测可选），本产品遥测显式关闭
 * （clineSDK.md §4），不安装真实遥测包。stub 在遥测路径被意外启用时立即抛错（fail-fast），
 * 而非静默外发数据。
 */

export class PostHog {
  constructor() {
    throw new Error('posthog-node stub：遥测显式关闭，PostHog 不应被构造（检查是否误开了 feature-flags 遥测路径）')
  }

  async getAllFlagsAndPayloads(): Promise<never> {
    throw new Error('posthog-node stub：遥测显式关闭')
  }

  async shutdown(): Promise<never> {
    throw new Error('posthog-node stub：遥测显式关闭')
  }
}
