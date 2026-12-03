<script setup lang="ts">
/**
 * 设置 → 技能面板（只读表格）：SKILL.md 发现来源 项目 > ~/.anfogame/skills > ~/.agents/skills；
 * 改动经 MCP 面板「重载配置」生效。
 * 布局：面板吃满 TabsContent 高度（h-full），表格区自管内部滚动（anfo Scroll 自绘条，
 * 滚动不落在面板级 Scroll 上），表头 sticky 钉在滚动容器顶。
 */
import { onMounted, ref } from 'vue'
import { callShell, ShellError } from '@/lib/shell'
import { Scroll } from '@/components/anfo'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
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
  <div class="flex h-full flex-col gap-3 text-sm">
    <h3 class="flex-none text-sm font-medium text-muted-foreground">
      技能（SKILL.md；来源优先级 项目 &gt; ~/.anfogame/skills &gt; ~/.agents/skills）
    </h3>

    <Alert v-if="loadError !== null" variant="destructive" class="flex-none rounded-md px-2 py-1.5 text-xs">
      {{ loadError }}
    </Alert>
    <p v-if="loading" class="flex-none text-muted-foreground">加载中…</p>
    <!-- 表格区：拉伸填满剩余高度，超高在 Scroll 内滚（自绘条）。
         不用 ui Table 的外壳（其 div overflow-auto 为硬编码、props.class 只达内层
         table，无法从调用点解除）——直排原生 <table> 壳组合 ui/table 语义件，
         sticky 链上再无中间滚动容器，表头相对 anfo 视口钉顶 -->
    <Scroll v-else-if="skills.length > 0" class="min-h-0 flex-1" viewport-class="pr-3">
      <table class="w-full">
        <TableHeader class="sticky top-0 z-10 bg-card">
          <TableRow>
            <TableHead class="w-44 whitespace-nowrap">名称</TableHead>
            <TableHead class="w-16 whitespace-nowrap">来源</TableHead>
            <TableHead>描述</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="skill in skills" :key="`${skill.source}:${skill.name}`">
            <TableCell class="whitespace-nowrap font-mono text-xs">{{ skill.name }}</TableCell>
            <!-- nowrap 锁 min-content 到整个 Badge 宽：防 auto 布局把列压到单字宽致 CJK 逐字换行 -->
            <TableCell class="whitespace-nowrap"><Badge variant="secondary">{{ SOURCE_LABELS[skill.source] }}</Badge></TableCell>
            <!-- w-full max-w-0：auto 布局表格里让描述列吸收剩余宽度的 truncate 惯用法 -->
            <TableCell class="w-full max-w-0 truncate text-muted-foreground" :title="skill.description">
              {{ skill.description }}
            </TableCell>
          </TableRow>
        </TableBody>
      </table>
    </Scroll>
    <p v-else class="flex-none leading-relaxed text-muted-foreground">
      未发现技能。在上述目录放置 &lt;name&gt;/SKILL.md（frontmatter 含 name + description）即对 agent 生效，
      或在 MCP 面板点击「重载配置」立即生效。
    </p>
  </div>
</template>
