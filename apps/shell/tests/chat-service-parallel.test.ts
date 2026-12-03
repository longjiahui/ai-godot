/**
 * ChatService 多会话并行（thread 级单飞）行为测试（mock 模式，不触碰 gateway/LLM）：
 * - 两会话并行 run：事件按 threadId 分流互不串台、各自终态收敛、终态簿记清空
 * - 同会话单飞：运行中再 send 拒绝 E_CHAT_RUNNING（消息缩为该会话级）
 * - abort 定向：只停目标会话，另一会话继续跑完（send promise 必落，无永久 running）
 * - 运行中设置类放行：连接 CRUD / MCP 保存 / agent-reload / 新建会话不互斥；
 *   归档/删除运行中会话仍拒绝（目标会话级不变式）
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { GatewayManager } from '../src/main/gateway/manager'
import { ChatService } from '../src/main/chat/chat-service'
import { createPlainCipher } from '../src/main/chat/connectors'
import type { ChatEvent, ConnectorSaveInput, McpServerEntryDto } from '../src/shared/ipc'
import { CHAT_THREAD_PLACEHOLDER_TITLE } from '../src/shared/title'

process.env.ANFOGAME_CHAT_MODE = 'mock'

const tmpRoot = mkdtempSync(join(tmpdir(), 'anfogame-chat-parallel-'))

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function makeService(): { svc: ChatService; events: ChatEvent[] } {
  const events: ChatEvent[] = []
  const svc = new ChatService(
    // mock 模式不触碰 gateway（线程 API/发送全走内存假会话），stub 仅满足构造签名
    { gateway: {} as unknown as GatewayManager, projectPath: join(tmpRoot, 'proj'), apiKeyCipher: createPlainCipher(), homeDir: tmpRoot },
    (ev) => events.push(ev)
  )
  return { svc, events }
}

async function rejectsWith(p: Promise<unknown>, code: string): Promise<void> {
  try {
    await p
    expect.fail(`期望拒绝（${code}），实际成功`)
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code)
  }
}

describe('ChatService 多会话并行（thread 级单飞）', () => {
  it('两会话并行 run：事件按 threadId 分流互不串台，各自 completed，终态簿记清空', async () => {
    const { svc, events } = makeService()
    const a = await svc.newThread()
    const b = await svc.newThread()
    await svc.selectThread(a.id)
    const pa = svc.send('并行甲消息', 'c', 'm')
    await svc.selectThread(b.id)
    const pb = svc.send('并行乙消息', 'c', 'm')
    await Promise.all([pa, pb])

    const started = events.filter((e) => e.type === 'run-started')
    expect(started.map((e) => e.threadId).sort()).toEqual([a.id, b.id].sort())

    // 文本/工具载荷按会话分流：甲只出现在 A 事件、乙只出现在 B 事件
    for (const ev of events) {
      const payload = JSON.stringify(ev)
      if (ev.threadId === a.id) expect(payload).not.toContain('乙')
      if (ev.threadId === b.id) expect(payload).not.toContain('甲')
    }
    const finished = events.filter((e) => e.type === 'run-finished')
    expect(finished.map((e) => (e as { status: string }).status)).toEqual(['completed', 'completed'])
    expect(finished.map((e) => e.threadId).sort()).toEqual([a.id, b.id].sort())

    const list = await svc.listThreads()
    expect(list.runningThreadIds).toEqual([])
    // 标题落定 per-thread：两会话占位标题各自改写（互不覆盖）
    const titles = new Map(list.threads.map((t) => [t.id, t.title]))
    expect(titles.get(a.id)).not.toBe(CHAT_THREAD_PLACEHOLDER_TITLE)
    expect(titles.get(b.id)).not.toBe(CHAT_THREAD_PLACEHOLDER_TITLE)
    expect(titles.get(a.id)).not.toBe(titles.get(b.id))
  }, 20000)

  it('同会话单飞：运行中再 send 拒绝 E_CHAT_RUNNING（其他会话不受影响）', async () => {
    const { svc } = makeService()
    const a = await svc.newThread()
    await svc.selectThread(a.id)
    const pa = svc.send('会话甲的长文本', 'c', 'm')
    await rejectsWith(svc.send('会话甲的第二条', 'c', 'm'), 'E_CHAT_RUNNING')
    await pa
    // run 结束后同会话可再发（终态簿记已清）
    await svc.selectThread(a.id)
    await svc.send('会话甲的第三条', 'c', 'm')
  }, 20000)

  it('abort 定向：只停目标会话（aborted），另一会话继续跑完（completed），send promise 必落', async () => {
    const { svc, events } = makeService()
    const a = await svc.newThread()
    const b = await svc.newThread()
    await svc.selectThread(a.id)
    const pa = svc.send('中止甲消息', 'c', 'm')
    await svc.selectThread(b.id)
    const pb = svc.send('继续乙消息', 'c', 'm')
    svc.abort(a.id)
    const statusA = await pa.then(() => events.filter((e) => e.type === 'run-finished' && e.threadId === a.id))
    await pb
    expect((statusA.at(-1) as { status: string }).status).toBe('aborted')
    const finishedB = events.filter((e) => e.type === 'run-finished' && e.threadId === b.id)
    expect(finishedB.map((e) => (e as { status: string }).status)).toEqual(['completed'])
    expect((await svc.listThreads()).runningThreadIds).toEqual([])
  }, 20000)

  it('运行中设置类放行：连接/MCP/agent-reload/新建会话不互斥；归档与删除仍按目标会话拒绝', async () => {
    const { svc } = makeService()
    const a = await svc.newThread()
    const idle = await svc.newThread()
    await svc.selectThread(a.id)
    const pa = svc.send('设置放行甲消息', 'c', 'm')

    const connector: ConnectorSaveInput = { name: '运行中保存', providerId: 'minimax-cn', customModels: ['m1'], apiKey: 'k' }
    expect(await svc.saveConnector(connector)).toBeNull()
    const mcpEntry: McpServerEntryDto = { type: 'stdio', command: 'node', args: ['--version'] }
    expect(await svc.saveMcpServer('project', 'smoke-srv', mcpEntry)).toBeNull()
    expect(svc.reloadAgent()).toBeNull()
    const createdDuringRun = await svc.newThread() // 运行中新建会话（旧实现被 E_CHAT_RUNNING 拒绝）
    expect(createdDuringRun.id).not.toBe(a.id)

    await rejectsWith(svc.archiveThread(a.id), 'E_CHAT_RUNNING') // 目标会话运行中
    await expect(svc.archiveThread(idle.id)).resolves.toBeDefined() // 空闲会话不受他会话影响
    await rejectsWith(svc.deleteThread(a.id), 'E_CHAT_RUNNING')
    await pa
    await expect(svc.deleteThread(a.id)).resolves.toBeNull() // 终态后可删
    const list = await svc.listThreads()
    expect(list.threads.some((t) => t.id === a.id)).toBe(false)
  }, 20000)
})
