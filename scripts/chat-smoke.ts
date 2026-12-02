/**
 * P0-2 冒烟脚本（bun run，headless，不经 Electron UI）：
 * 用生产 ChatService 的 agent 路径真实调用 MiniMax CN（openai-compatible），
 * 验证 clineSDK.md P0-2 的 provider 层：Agent 构造 → 真实请求 → mock tool（echo）执行 →
 * 事件流完整 → abort 生效。IPC→renderer 渲染链由 mock 模式活体验证另行覆盖。
 *
 * 配置来源：%LOCALAPPDATA%\anfogame\agent-llm.json（用户授权复用；key 不回显不落盘）。
 * 付费收敛：两个短请求（工具调用 + abort），消息长度有界。
 *
 * 运行：bun run scripts/chat-smoke.ts（工作目录 apps/shell 或仓库根均可，路径按脚本定位）
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GatewayManager } from '../apps/shell/src/main/gateway/manager'
import { ChatService } from '../apps/shell/src/main/chat/chat-service'
import type { ChatEvent } from '../apps/shell/src/shared/ipc'

const cfgPath = join(process.env.LOCALAPPDATA ?? '', 'anfogame', 'agent-llm.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as { endpoint: string; apiKey: string; model: string }

process.env.ANFOGAME_CHAT_MODE = 'agent'
process.env.ANFOGAME_CHAT_BASE_URL = cfg.endpoint
process.env.ANFOGAME_CHAT_MODEL = cfg.model
process.env.ANFOGAME_CHAT_API_KEY = cfg.apiKey

// 注意：本脚本为 P0-2 历史冒烟，gateway 依赖引入 ChatService 后未同步更新（send 需真实 gateway sidecar）。
// 这里仅按当前构造签名机械对齐（占位 opts，不 ensure 不 spawn）；工具调用冒烟请在壳内活体执行。
const gateway = new GatewayManager({
  appRoot: import.meta.dir,
  dbPath: join(import.meta.dir, '.chat-smoke-gateway.db'),
  httpPort: 0,
  wsPort: 0,
  projectId: 'chat-smoke',
  projectPath: import.meta.dir
})

const events: ChatEvent[] = []
const svc = new ChatService({ gateway, projectPath: import.meta.dir }, (ev) => {
  events.push(ev)
  const summary =
    ev.type === 'text-delta'
      ? JSON.stringify(ev.text)
      : ev.type === 'tool-call'
        ? `tool=${ev.toolName}`
        : ev.type === 'tool-result'
          ? `isError=${ev.isError}`
          : ev.type === 'run-finished'
            ? `status=${ev.status}${ev.errorMessage !== null ? ` err=${ev.errorMessage.slice(0, 200)}` : ''}`
            : ''
  console.log(`[event] ${ev.type} ${summary}`)
})

function fail(msg: string): never {
  console.error(`[SMOKE FAIL] ${msg}`)
  process.exit(1)
}

// 场景 A：真实请求 + echo 工具调用（P0-2 主链路）
console.log('=== A: tool-calling run ===')
await svc.send('请调用 echo 工具一次，text 参数传 hello-anfogame，然后用一句话确认完成。不要做别的事。')
{
  const types = events.map((e) => e.type)
  const hasToolCall = types.includes('tool-call')
  const hasToolResult = types.includes('tool-result')
  const finished = events.find((e): e is Extract<ChatEvent, { type: 'run-finished' }> => e.type === 'run-finished')
  if (!hasToolCall || !hasToolResult) fail(`echo 工具未被调用（事件序列: ${types.join(' -> ')}）——MiniMax CN function calling 兼容层不达标`)
  if (finished === undefined || finished.status !== 'completed') fail(`run 未完成（${finished?.status ?? '无终态'}）`)
  if (!events.some((e) => e.type === 'text-delta')) fail('无任何 text-delta（无流式文本）')
  console.log('[A PASS] 真实请求 + echo 工具调用 + 流式文本 + completed 终态')
}

// 场景 B：abort 传播（发出即中止）
console.log('=== B: abort run ===')
events.length = 0
const pending = svc.send('请写一篇 800 字的散文。')
svc.abort()
await pending
{
  const finished = events.find((e): e is Extract<ChatEvent, { type: 'run-finished' }> => e.type === 'run-finished')
  if (finished === undefined) fail('abort 后无 run-finished 终态（永久 running）')
  if (finished!.status !== 'aborted') fail(`abort 终态非 aborted: ${finished!.status}`)
  console.log('[B PASS] abort 传播生效，run 收敛为 aborted 终态')
}

console.log('[SMOKE PASS] P0-2 provider 层全部通过')
