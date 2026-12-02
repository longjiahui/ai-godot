/**
 * LLM provider 白名单目录（后端定义，IPC 投影给设置界面）。
 *
 * provider = 厂商接入定义（SDK providerId + 默认端点 + 模型清单 + 协议级请求体扩展）；
 * connector = 基于 provider 的用户连接实例（apiKey / baseUrl 覆盖 / modelId），见 connectors.ts。
 *
 * 手写白名单而非动态拉 @cline/llms registry（数百个 provider 淹没下拉、文案不可控）；
 * 首期统一走 openai-compatible 直连面（MiniMax 路径已实证；DeepSeek/GLM 官方 API 均 OpenAI 兼容），
 * baseUrl 显式声明（不依赖 SDK catalog 默认值——测试连接与运行时用同一端点，单一事实）。
 *
 * 模型清单 2026-12-03 按各厂商发布记录刷新（模型能力标注 vision 仅作发送前提示，非硬门控）：
 * - MiniMax：M3.1-Flash（2026-10-19，原生多模态图/视频输入、1M 上下文、reasoning_effort 可调）
 *   与 M3（2026-06-01，多模态 chat 输入）均支持图片（image_url base64/URL，单图 ≤10MB）；M2.x 已过时移除。
 * - DeepSeek：deepseek-flash = V4.1-Flash-1017（2026-09-10 GA，原生视觉，单图 ≤32MB）；
 *   deepseek-v4-pro 文本旗舰（无视觉）；deepseek-chat / deepseek-reasoner 已于 2026-07-24 停用，移除。
 * - GLM：glm-5.4（2026-12-02 API 上线，原生图像/视频/文件多模态、1M 上下文）、glm-5.3-flash
 *   （2026-08-26，原生多模态视觉、高效混合架构）支持图片；glm-5.3（2026-08-19，coding 文本旗舰，
 *   与 5.4 的差异即无多模态输入）保留为文本选项；4.x 全线移除。
 * 三家端点自身限额均宽于 @cline/llms 0.2.2 的图片限额（编码 5MB/请求累计 8MB），产品约束以 SDK 为准。
 */

import { ServiceError } from '../errors'
import type { ProviderModelView } from '../../shared/ipc'

export interface ProviderDescriptor {
  /** 目录键（connector.providerId 引用此 id） */
  id: string
  /** 展示名（中文） */
  label: string
  /** @cline/llms gateway 的 providerId */
  providerId: string
  /** 默认端点；null = 必须由 connector 提供 baseUrl */
  defaultBaseUrl: string | null
  /** 常用模型清单（表单下拉；恒可手填覆盖；vision = 目录声明支持图片输入） */
  models: readonly ProviderModelView[]
  /** 默认模型；null = 必须手填 */
  defaultModelId: string | null
  /**
   * 请求体扩展注入（厂商私有参数，非 OpenAI 标准；实现细节，不进 IPC 面）。
   * 经 scoped fetch 注入 JSON POST 请求体（ChatService.createProviderFetch）。
   */
  requestBody?: Record<string, unknown>
}

export const PROVIDER_CATALOG: readonly ProviderDescriptor[] = [
  {
    id: 'minimax-cn',
    label: 'MiniMax（CN）',
    providerId: 'openai-compatible',
    defaultBaseUrl: 'https://api.minimax.cn/v1',
    models: [
      { id: 'MiniMax-M3.1-Flash', vision: true },
      { id: 'MiniMax-M3', vision: true }
    ],
    defaultModelId: 'MiniMax-M3.1-Flash',
    // MiniMax 扩展参数：true → 思考内容走 reasoning_content 分离字段（缺省以 <think> 内嵌
    // content，SDK/AI SDK 均不解析该标签会污染正文；AI SDK 原生读取 reasoning_content 转 reasoning 流）
    requestBody: { reasoning_split: true }
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    providerId: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com',
    models: [
      { id: 'deepseek-flash', vision: true },
      { id: 'deepseek-v4-pro', vision: false }
    ],
    defaultModelId: 'deepseek-flash'
  },
  {
    id: 'glm',
    label: 'GLM（智谱）',
    providerId: 'openai-compatible',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: [
      { id: 'glm-5.4', vision: true },
      { id: 'glm-5.3-flash', vision: true },
      { id: 'glm-5.3', vision: false }
    ],
    defaultModelId: 'glm-5.4'
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容端点',
    providerId: 'openai-compatible',
    defaultBaseUrl: null,
    models: [],
    defaultModelId: null
  }
]

/** 目录单点查找：目录外 id（版本回退/手改文件）结构化拒绝，不静默。 */
export function providerDescriptorOf(id: string): ProviderDescriptor {
  const hit = PROVIDER_CATALOG.find((p) => p.id === id)
  if (hit === undefined) {
    throw new ServiceError('E_CONNECTOR_PROVIDER_MISSING', `provider 不在目录内: ${id}（目录已变更？请编辑该连接重新选择）`)
  }
  return hit
}
