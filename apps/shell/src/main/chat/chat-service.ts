/**
 * ChatService：壳内 chat agent 的主进程编排（M3 / P0 冒烟）。
 *
 * - agent 模式：Cline SDK 轻量 Agent（providerId=openai-compatible + MiniMax CN baseUrl 显式指定）。
 *   配置惰性构造（首次 send 时），缺任一 env 抛 E_CHAT_NOT_CONFIGURED（fail-fast，不阻塞壳其余功能）。
 * - mock 模式：显式 ANFOGAME_CHAT_MODE=mock 进入（P0 冒烟专用，合成 ChatEvent 流验证 IPC 全链），
 *   绝不作为配置缺失时的静默兜底。
 * - run 单飞：running 时 send 拒绝 E_CHAT_RUNNING；一切 run 有终态（completed/aborted/error），无永久 running。
 */

import { Agent, createTool, type AgentTool } from '@cline/sdk'
import { ServiceError } from '../errors'
import { logger } from '../logger'
import type { ChatEvent, ChatRunStatus } from '../../shared/ipc'
import { projectAgentEvent, mapRunStatus } from './events'

export type ChatMode = 'mock' | 'agent'

/** 环境变量读取：`env || default`（空串视为未设置）。 */
function envOr(name: string, fallback: string): string {
  return process.env[name] || fallback
}

function resolveMode(): ChatMode {
  const raw = envOr('ANFOGAME_CHAT_MODE', 'agent')
  if (raw === 'mock' || raw === 'agent') return raw
  // 配置错误立即暴露，不静默回落
  throw new Error(`ANFOGAME_CHAT_MODE 非法值: ${raw}（合法：mock | agent）`)
}

/** P0 冒烟 mock 工具：原样回显输入（clineSDK.md P0-2）。 */
function buildEchoTool(): AgentTool {
  return createTool({
    name: 'echo',
    description: 'P0 冒烟 mock 工具：原样返回输入文本。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要回显的文本' } },
      required: ['text'],
      additionalProperties: false
    },
    execute: async (input: unknown) => {
      const text = typeof (input as { text?: unknown })?.text === 'string' ? (input as { text: string }).text : ''
      return { echoed: text }
    }
  })
}

/** mock 模式合成流的节奏常量（总时长有界，杜绝永久 running）。 */
const MOCK_TICK_MS = 24

export class ChatService {
  private readonly mode: ChatMode
  private readonly onEvent: (ev: ChatEvent) => void
  private agent: Agent | null = null
  private running = false
  private abortRequested = false
  private mockTimer: ReturnType<typeof setInterval> | null = null

  constructor(onEvent: (ev: ChatEvent) => void) {
    this.mode = resolveMode()
    this.onEvent = onEvent
    logger.info('chat service ready', { mode: this.mode })
  }

  get isRunning(): boolean {
    return this.running
  }

  /** 发送一条用户消息并驱动一次 run；终态经 onEvent(run-finished) 通知。 */
  async send(text: string): Promise<void> {
    const trimmed = text.trim()
    if (trimmed.length === 0) throw new ServiceError('E_CHAT_EMPTY', '消息为空')
    if (this.running) throw new ServiceError('E_CHAT_RUNNING', '当前 run 进行中，请先中止或等待完成')
    this.running = true
    this.abortRequested = false
    try {
      if (this.mode === 'mock') await this.runMock(trimmed)
      else await this.runAgent(trimmed)
    } finally {
      this.running = false
      this.stopMockTimer()
    }
  }

  /** 中止当前 run（P0-vue-3：onCancel → IPC → abort() 传播）。无进行中 run 时为无害 no-op。 */
  abort(): void {
    if (!this.running) return
    this.abortRequested = true
    if (this.mode === 'mock') {
      this.stopMockTimer()
      this.emit({ type: 'run-finished', status: 'aborted', outputText: '', errorMessage: null })
    } else {
      this.agent?.abort('user-cancelled')
    }
  }

  /** 壳退出时清理；mock 定时器兜底不留悬挂句柄。 */
  dispose(): void {
    this.stopMockTimer()
    if (this.agent !== null) {
      this.agent.abort('shell-exiting')
      this.agent = null
    }
  }

  private emit(ev: ChatEvent): void {
    this.onEvent(ev)
  }

  private stopMockTimer(): void {
    if (this.mockTimer !== null) {
      clearInterval(this.mockTimer)
      this.mockTimer = null
    }
  }

  /* ----------------------------- mock 模式 ----------------------------- */

  private runMock(text: string): Promise<void> {
    return new Promise((resolve) => {
      this.emit({ type: 'run-started' })
      // 合成剧本：流式文本 → echo 工具调用 → 工具结果 → 收尾文本（完成即 resolve，总时长有界）
      const chunks = [`收到：`, text, `。`, `我先用 echo 工具回显验证链路，`, `然后给出结论。`]
      let i = 0
      let toolPhase = false
      let tailPhase = false
      this.mockTimer = setInterval(() => {
        if (this.abortRequested) {
          resolve()
          return
        }
        if (!toolPhase) {
          const chunk = chunks[i]
          if (chunk === undefined) {
            toolPhase = true
            this.emit({ type: 'tool-call', toolCallId: 'mock-call-1', toolName: 'echo', input: { text } })
            return
          }
          i += 1
          this.emit({ type: 'text-delta', text: chunk })
          return
        }
        if (!tailPhase) {
          tailPhase = true
          this.emit({ type: 'tool-result', toolCallId: 'mock-call-1', output: { echoed: text }, isError: false })
          return
        }
        this.stopMockTimer()
        if (this.abortRequested) {
          resolve()
          return
        }
        this.emit({ type: 'text-delta', text: `echo 完成，链路正常。` })
        this.emit({ type: 'run-finished', status: 'completed', outputText: `echo 完成，链路正常。`, errorMessage: null })
        resolve()
      }, MOCK_TICK_MS)
    })
  }

  /* ----------------------------- agent 模式 ----------------------------- */

  /**
   * 惰性构造 Agent：缺配置抛 E_CHAT_NOT_CONFIGURED（业务错误 → renderer 结构化提示），
   * 不在壳启动期阻塞非 chat 功能。
   */
  private ensureAgent(): Agent {
    if (this.agent !== null) return this.agent
    const baseUrl = envOr('ANFOGAME_CHAT_BASE_URL', '')
    const model = envOr('ANFOGAME_CHAT_MODEL', '')
    const apiKey = envOr('ANFOGAME_CHAT_API_KEY', '')
    if (baseUrl === '' || model === '' || apiKey === '') {
      throw new ServiceError(
        'E_CHAT_NOT_CONFIGURED',
        'chat 未配置：需要 ANFOGAME_CHAT_BASE_URL / ANFOGAME_CHAT_MODEL / ANFOGAME_CHAT_API_KEY（MiniMax CN OpenAI 兼容端点）'
      )
    }
    const created = new Agent({
      providerId: 'openai-compatible',
      modelId: model,
      apiKey,
      baseUrl,
      tools: [buildEchoTool()]
    })
    created.subscribe((ev) => {
      // SDK abort() 在其 abortController 创建前是静默 no-op（0.2.2 实测：execute 异步初始化窗口）。
      // run-started 等事件必在 controller 创建后发出——此处补刀保证 send 早期的 abort 落地（幂等）。
      if (this.abortRequested) this.agent?.abort('user-cancelled')
      let projected: ChatEvent | null
      try {
        projected = projectAgentEvent(ev)
      } catch (e) {
        // SDK 协议违约（如 tool-result part 缺失）：结构化上报而不是静默吞掉
        logger.error('agent event projection failed', e)
        this.emit({ type: 'run-finished', status: 'error', outputText: '', errorMessage: String(e) })
        return
      }
      if (projected !== null) this.emit(projected)
    })
    this.agent = created
    return created
  }

  private async runAgent(text: string): Promise<void> {
    const agent = this.ensureAgent()
    let resultStatus: ChatRunStatus
    let outputText = ''
    let errorMessage: string | null = null
    try {
      const result = await agent.run(text)
      resultStatus = mapRunStatus(result.status)
      outputText = result.outputText
      errorMessage = result.error?.message ?? null
    } catch (e) {
      // abort 路径：SDK 以异常中断 run；按 abortRequested 区分中止与真错误
      if (this.abortRequested) {
        resultStatus = 'aborted'
      } else {
        resultStatus = 'error'
        errorMessage = e instanceof Error ? e.message : String(e)
        logger.error('agent run failed', e)
      }
    }
    this.emit({ type: 'run-finished', status: resultStatus, outputText, errorMessage })
  }
}
