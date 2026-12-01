import { computed, ref } from 'vue'

/** 项目实体（原型 mock；真实实现 = gateway SQLite 的 Project 实体）。 */
export interface Project {
  id: string
  name: string
  description?: string
  path: string
}

/** 新建/编辑对话框的提交载荷（description 缺省 = 未填写）。 */
export interface ProjectDraft {
  name: string
  description?: string
  path: string
}

/** 会话（原型 mock；真实实现 = gateway Session 实体：{id, projectId, 来源 agent, 起止}）。
 *  running = 无结束时间的活动会话（缺省 = 空闲）。
 *  draft = 占位会话：新建后未发送任何消息前不真正存在，切走即移除。 */
export interface Session {
  id: string
  projectId: string
  title: string
  running?: boolean
  draft?: boolean
}

/** 原型 mock 种子数据：样例内容，真实实现时由 gateway project_list 顶替。 */
const seed: Project[] = [
  {
    id: 'p-1',
    name: 'asteroid-miner',
    description: '小行星采矿 roguelike：程序生成矿道与资源升级循环',
    path: 'C:\\Users\\longj\\games\\asteroid-miner'
  },
  {
    id: 'p-2',
    name: 'pixel-dungeon',
    description: '像素地牢 crawl：四层 Boss 与每日挑战种子',
    path: 'C:\\Users\\longj\\games\\pixel-dungeon'
  },
  { id: 'p-3', name: 'space-shooter', path: 'D:\\workspace\\space-shooter' },
  {
    id: 'p-4',
    name: 'fishing-town',
    description: '海镇生活模拟：钓鱼、修船与 NPC 日程',
    path: 'C:\\Users\\longj\\games\\fishing-town'
  }
]

const seedSessions: Session[] = [
  { id: 's-1', projectId: 'p-1', title: '生成矿道程序化生成器', running: true },
  { id: 's-2', projectId: 'p-1', title: '掉落与经济曲线调参' },
  { id: 's-3', projectId: 'p-2', title: '四层 Boss 行为树搭建' },
  { id: 's-4', projectId: 'p-4', title: 'NPC 日程系统原型', running: true },
  { id: 's-5', projectId: 'p-4', title: '钓鱼小游戏手感迭代' }
]

/** 模块级单例：App 与 Sidebar 共享同一份 mock 状态。 */
const projects = ref<Project[]>([...seed])
const sessions = ref<Session[]>([...seedSessions])
const selectedSessionId = ref<string | null>(seedSessions[0]?.id ?? null)

export function useProjects() {
  const selectedSession = computed(
    () => sessions.value.find((s) => s.id === selectedSessionId.value) ?? null
  )
  /** 选中会话所属项目（项目本身不可选中，画布上下文由会话派生）。 */
  const selectedProject = computed(() => {
    const session = selectedSession.value
    return session ? (projects.value.find((p) => p.id === session.projectId) ?? null) : null
  })

  function selectSession(id: string): void {
    // 占位会话在切走时移除（发过消息才转正保留）
    sessions.value = sessions.value.filter((s) => !s.draft || s.id === id)
    selectedSessionId.value = id
  }

  /** 新建占位会话：立即选中；同项目已有占位则先移除（单占位语义）。 */
  function createDraftSession(projectId: string): Session {
    sessions.value = sessions.value.filter((s) => !(s.draft && s.projectId === projectId))
    const session: Session = {
      id: `s-${Date.now().toString(36)}`,
      projectId,
      title: '新会话',
      draft: true
    }
    sessions.value.push(session)
    selectedSessionId.value = session.id
    return session
  }

  /** 首条消息落地 = 占位会话转正。 */
  function confirmDraft(): void {
    const current = sessions.value.find((s) => s.id === selectedSessionId.value)
    if (current?.draft) delete current.draft
  }

  function sessionsOf(projectId: string): Session[] {
    return sessions.value.filter((s) => s.projectId === projectId)
  }

  /** 选中会话被移除/归档后回落到首个剩余会话。 */
  function syncSelection(): void {
    const stillThere = sessions.value.some((s) => s.id === selectedSessionId.value)
    if (!stillThere) selectedSessionId.value = sessions.value[0]?.id ?? null
  }

  function create(draft: ProjectDraft): Project {
    const project: Project = { id: `p-${Date.now().toString(36)}`, ...draft }
    projects.value.push(project)
    return project
  }

  function update(id: string, draft: ProjectDraft): void {
    const current = projects.value.find((p) => p.id === id)
    if (!current) return
    current.name = draft.name
    current.path = draft.path
    if (draft.description === undefined) delete current.description
    else current.description = draft.description
  }

  function remove(id: string): void {
    const index = projects.value.findIndex((p) => p.id === id)
    if (index < 0) return
    projects.value.splice(index, 1)
    // 级联清理该项目会话，选中态回落
    sessions.value = sessions.value.filter((s) => s.projectId !== id)
    syncSelection()
  }

  /** 归档会话：从活动列表移除（真实实现 = 置 archivedAt，gateway 侧；运行中会话先收敛再归档）。 */
  function archive(id: string): void {
    const index = sessions.value.findIndex((s) => s.id === id)
    if (index < 0) return
    sessions.value.splice(index, 1)
    syncSelection()
  }

  return {
    projects,
    sessions,
    selectedSessionId,
    selectedSession,
    selectedProject,
    selectSession,
    createDraftSession,
    confirmDraft,
    sessionsOf,
    create,
    update,
    remove,
    archive
  }
}
