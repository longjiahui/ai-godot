<script setup lang="ts">
/**
 * 项目行操作菜单项（SSOT）：空闲态「启动」下拉与运行态「更多」下拉共用同一份实现，
 * 差异只由 props 控制（是否带静默启动、禁用态），禁止在两处复制菜单项标记。
 */
import { LoaderCircle, Pencil, Play, Trash2 } from 'lucide-vue-next'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'

withDefaults(
  defineProps<{
    /** 是否显示「静默启动」项（空闲态启动下拉 = true；运行态更多菜单 = false） */
    silentStart?: boolean
    /** 静默启动 invoke 在途（项内 spinner） */
    launching?: boolean
    editDisabled?: boolean
    removeDisabled?: boolean
  }>(),
  { silentStart: false, launching: false, editDisabled: false, removeDisabled: false }
)

const emit = defineEmits<{
  (e: 'launchSilent'): void
  (e: 'edit'): void
  (e: 'remove'): void
}>()
</script>

<template>
  <DropdownMenuItem
    v-if="silentStart"
    data-testid="launcher-launch-silent"
    class="gap-1.5 py-1.5 text-[11px]"
    @click="emit('launchSilent')"
  >
    <LoaderCircle v-if="launching" class="size-3 animate-spin motion-reduce:animate-none" />
    <Play v-else class="size-3" />
    <span class="flex min-w-0 flex-col gap-0.5">
      <span>静默启动</span>
      <span class="text-[10px] leading-4 text-muted-foreground">不开窗，原地拉起配套</span>
    </span>
  </DropdownMenuItem>
  <DropdownMenuSeparator v-if="silentStart" />
  <DropdownMenuItem
    data-testid="launcher-edit"
    class="gap-1.5 text-[11px]"
    :disabled="editDisabled"
    @click="emit('edit')"
  >
    <Pencil class="size-3" />
    编辑项目
  </DropdownMenuItem>
  <DropdownMenuItem
    data-testid="launcher-remove"
    variant="destructive"
    class="gap-1.5 text-[11px]"
    :disabled="removeDisabled"
    @click="emit('remove')"
  >
    <Trash2 class="size-3" />
    移除出列表
  </DropdownMenuItem>
</template>
