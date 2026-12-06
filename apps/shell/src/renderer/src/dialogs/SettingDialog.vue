<script lang="ts">
// 对话框 SFC 自包含约束（见 EditOrCreateProjectDialog 头注）：useDialogContext/defineExpose
// 泛型只用本地原始类型（boolean），shared/ipc 的视图类型只进响应式状态，不进泛型。
</script>

<script setup lang="ts">
/**
 * 统一设置对话框（workspace 侧栏入口；shadcn-vue Dialog + Tabs 实现）：
 * 高度恒 70vh；左侧贴边通高 tab 栏（常规 / 连接 / MCP / 技能），内容区为各自管数据装载的面板组件
 * （GeneralPanel / ConnectorsPanel / McpPanel / SkillsPanel——各自独立装载，面板间零共享状态）。
 * vite-dialogs-plugin 调用形态不变：挂载即开（open 恒 true），reka Dialog 的 Esc/遮罩关闭
 * 事件转发为 reject('dismiss')；面板破坏性操作均经 ConfirmDialog 二次确认。
 */
import { ref } from 'vue'
import { useDialogContext, createDialogExpose, type DialogExposed } from '@anfo/vite-dialogs-plugin/runtime'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Scroll } from '@/components/anfo'
import ConnectorsPanel from '@/components/settings/ConnectorsPanel.vue'
import GeneralPanel from '@/components/settings/GeneralPanel.vue'
import McpPanel from '@/components/settings/McpPanel.vue'
import SkillsPanel from '@/components/settings/SkillsPanel.vue'

const { resolve, reject } = useDialogContext<boolean>()

// 挂载即开；reka Dialog 的 Esc / 遮罩点击 / 关闭按钮 → update:open(false) → reject
const open = ref(true)
function onOpenChange(next: boolean): void {
  if (!next) reject('dismiss')
}
</script>

<template>
  <!-- TooltipProvider 必须在对话框**自己的**应用根内：vite-dialogs-plugin 每个对话框
       都 createApp + mount 到独立 host（页面根级 TooltipProvider 的 provide 不跨 Vue
       app 边界），漏掉时 reka TooltipRoot 的 setup 会抛「Injection not found」，把挂载
       到一半的子树（instance.subTree === null）留在树里，后续 patch/unmount 连锁报
       `Cannot read properties of null (reading 'emitsOptions'/'type')`。 -->
  <TooltipProvider>
    <Dialog :open="open" @update:open="onOpenChange">
      <!-- 高度恒 70vh + p-0：基类 grid 改 flex 列（grid 行高随内容撑、flex-1 失效导致
           高度塌陷），padding 归零后左栏灰底直贴对话框左缘（无白边），header/内容/
           footer 各自管内边距。
           宽度：DialogContent 基类带 sm:max-w-sm（≥640px 生效），只传无前缀的 max-w-*
           会被它压回 24rem——必须成对传 sm: 前缀的 max-w 才真正放宽到 72rem。 -->
      <DialogContent class="flex h-[70vh] w-[92vw] max-w-[72rem] flex-col gap-0 overflow-hidden p-0 sm:max-w-[72rem]">
        <DialogHeader class="px-6 pb-4 pt-5">
          <DialogTitle>设置</DialogTitle>
        </DialogHeader>

        <Tabs default-value="general" class="flex min-h-0 flex-1">
          <!-- 左侧竖排 tab 栏：贴左缘通高灰底（水平 flex 默认 stretch 拉满列高），
               trigger 组顶部对齐（覆盖基类 justify-center），去圆角防贴边露白 -->
          <TabsList class="flex h-auto w-24 flex-none flex-col items-stretch justify-start gap-0.5 rounded-none bg-muted/50 p-2">
            <TabsTrigger value="general" class="justify-start px-3 py-1.5 data-[state=active]:shadow-none">常规</TabsTrigger>
            <TabsTrigger value="connectors" class="justify-start px-3 py-1.5 data-[state=active]:shadow-none">连接</TabsTrigger>
            <TabsTrigger value="mcp" class="justify-start px-3 py-1.5 data-[state=active]:shadow-none">MCP</TabsTrigger>
            <TabsTrigger value="skills" class="justify-start px-3 py-1.5 data-[state=active]:shadow-none">技能</TabsTrigger>
          </TabsList>

          <!-- 内容区（面板各自装载；TabsContent 由 reka 惰性挂载并保持已挂载状态，表单草稿跨 tab 保留） -->
          <Scroll class="min-h-0 min-w-0 flex-1" viewport-class="py-5 pl-6 pr-3">
            <TabsContent value="general" class="mt-0">
              <GeneralPanel />
            </TabsContent>
            <TabsContent value="connectors" class="mt-0">
              <ConnectorsPanel />
            </TabsContent>
            <TabsContent value="mcp" class="mt-0">
              <McpPanel />
            </TabsContent>
            <!-- 技能面板自管内部滚动（sticky 表头），需吃满 viewport 高度 -->
            <TabsContent value="skills" class="mt-0 h-full">
              <SkillsPanel />
            </TabsContent>
          </Scroll>
        </Tabs>

        <DialogFooter class="px-6 pb-5">
          <Button variant="outline" @click="resolve(true)">关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </TooltipProvider>
</template>
