<script setup lang="ts">
/**
 * 常规设置面板：外观（亮 / 暗主题选择）。
 * 经 useTheme.setTheme 即改即生效（html.dark 类 + localStorage 持久化单点在 composable）。
 */
import { Moon, Sun } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useTheme } from '@/composables/useTheme'

const { isDark, setTheme } = useTheme()

/** 选中态：primary 描边 + 淡底（与用户气泡同一强调语言）；未选中灰字。 */
function optionClass(active: boolean): string {
  return active ? 'border-primary/60 bg-primary/10 text-foreground' : 'text-muted-foreground'
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-col gap-1.5">
      <Label>外观</Label>
      <div class="flex items-center gap-1.5" role="radiogroup" aria-label="外观主题">
        <Button
          variant="outline"
          size="sm"
          role="radio"
          :aria-checked="!isDark"
          :class="optionClass(!isDark)"
          @click="setTheme(false)"
        >
          <Sun class="size-3.5" />
          亮色
        </Button>
        <Button
          variant="outline"
          size="sm"
          role="radio"
          :aria-checked="isDark"
          :class="optionClass(isDark)"
          @click="setTheme(true)"
        >
          <Moon class="size-3.5" />
          暗色
        </Button>
      </div>
      <p class="text-[11px] text-muted-foreground">主题选择即时生效，并本地持久化。</p>
    </div>
  </div>
</template>
