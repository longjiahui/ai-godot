/**
 * 舞台会话线程（原型）：模块级单例 runtime，composer（StagePromptInput）与
 * 消息渲染器（StageMessages）共享同一线程。复用 chat/ 隔离层与 vitest 锁定的
 * 投影状态机；mock「agent」由合成事件流驱动（零真实请求）。
 */
import { reactive, watch } from 'vue'
import { applyChatEvent, appendUserMessage, createChatProjection } from '@/chat/projection'
import { buildAuiConfig, createChatRuntime } from '@/chat/runtime'
import { useProjects } from '@/composables/useProjects'

const state = reactive(createChatProjection())

let timer: ReturnType<typeof setInterval> | null = null

function cancelMockRun(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
  if (!state.isRunning) return
  applyChatEvent(state, {
    type: 'run-finished',
    status: 'aborted',
    outputText: '',
    errorMessage: null
  })
  sync()
}

function mockRun(text: string): void {
  if (state.isRunning) return
  applyChatEvent(state, { type: 'run-started' })
  sync()

  const reply = [
    `原型回显：${text}`,
    '',
    'assistant-ui composer 真实状态机驱动 · 无真实请求。',
    '',
    '**markdown 渲染演示**：',
    '- `inline code` 与 **加粗**',
    '- [链接](https://example.com) 与列表',
    '',
    '```gdscript',
    'func _ready() -> void:',
    '\tprint("hello anfogame")',
    '```'
  ].join('\n')
  const chunks: string[] = []
  for (let i = 0; i < reply.length; i += 8) chunks.push(reply.slice(i, i + 8))

  let i = 0
  timer = setInterval(() => {
    const chunk = chunks[i]
    i += 1
    if (chunk === undefined) {
      if (timer !== null) clearInterval(timer)
      timer = null
      applyChatEvent(state, {
        type: 'run-finished',
        status: 'completed',
        outputText: reply,
        errorMessage: null
      })
      sync()
      return
    }
    applyChatEvent(state, { type: 'text-delta', text: chunk })
    sync()
  }, 60)
}

const { runtime, sync } = createChatRuntime(state, {
  onNew: async (text) => {
    // 首条消息落地 = 占位会话转正
    confirmDraft()
    appendUserMessage(state, text)
    sync()
    void mockRun(text)
  },
  onCancel: async () => {
    cancelMockRun()
  }
})
const config = buildAuiConfig(runtime)

const { selectedSessionId, confirmDraft } = useProjects()

/** 切换会话 = 重置 mock 线程（真实实现将对齐 gateway session 快照）。 */
watch(selectedSessionId, () => {
  cancelMockRun()
  Object.assign(state, createChatProjection())
  sync()
})

export function useStageChat() {
  return { state, config }
}
