<script setup lang="ts">
/** 设置 → 技能面板（只读列表）：SKILL.md 发现来源 项目 > ~/.anfogame/skills > ~/.agents/skills；改动经 MCP 面板「重载配置」生效。 */
import { onMounted, ref } from 'vue'
import { callShell, ShellError } from '@/lib/shell'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import type { SkillView } from '../../../../shared/ipc'

const SOURCE_LABELS: Record<SkillView['source'], string> = { project: '项目', anfogame: '全局', agents: '通用' }

const skills = ref<SkillView[]>([])
const loading = ref(true)
const loadError = ref<string | null>(null)

onMounted(async () => {
  try {
    skills.value = await callShell(window.shell.chatSkills())
  } catch (e) {
    loadError.value = e instanceof ShellError ? `${e.code}: ${e.message}` : String(e)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 text-sm">
    <h3 class="flex-none text-sm font-medium text-muted-foreground">
      技能（SKILL.md；来源优先级 项目 &gt; ~/.anfogame/skills &gt; ~/.agents/skills）
    </h3>

    <Alert v-if="loadError !== null" variant="destructive" class="rounded-md px-2 py-1.5 text-xs">
      {{ loadError }}
    </Alert>
    <p v-if="loading" class="text-muted-foreground">加载中…</p>
    <ul v-else-if="skills.length > 0" class="flex flex-col">
      <li
        v-for="skill in skills"
        :key="`${skill.source}:${skill.name}`"
        class="flex items-baseline gap-2 border-b py-2 last:border-b-0"
      >
        <span class="flex-none font-mono text-xs">{{ skill.name }}</span>
        <Badge variant="secondary">{{ SOURCE_LABELS[skill.source] }}</Badge>
        <span class="truncate text-muted-foreground" :title="skill.description">
          {{ skill.description }}
        </span>
      </li>
    </ul>
    <p v-else class="leading-relaxed text-muted-foreground">
      未发现技能。在上述目录放置 &lt;name&gt;/SKILL.md（frontmatter 含 name + description）即对 agent 生效，
      或在 MCP 面板点击「重载配置」立即生效。
    </p>
  </div>
</template>
