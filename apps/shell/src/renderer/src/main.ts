import { createApp, h } from 'vue'
import './assets/main.css'
// tooltip 生成件新版要求显式 provider（reka TooltipRoot 注入 TooltipProviderContext）：
// 双页入口各包一次根级 TooltipProvider（delayDuration=0 组件默认），业务零改动。
import { TooltipProvider } from '@/components/ui/tooltip'

// 双页单 bundle：URL query 区分（launcher = manager 页 / workspace = 项目壳页）；
// 动态 import 让 launcher 不加载 assistant-ui/收编链等 workspace 重依赖。
const params = new URLSearchParams(window.location.search)
const page = params.get('page') ?? 'launcher'

if (page === 'workspace') {
  const projectId = params.get('projectId')
  if (projectId === null || projectId === '') {
    // 非法直入（无 projectId）：回 launcher
    const search = new URLSearchParams({ page: 'launcher' }).toString()
    window.location.search = search
  } else {
    const { default: App } = await import('./App.vue')
    createApp({ render: () => h(TooltipProvider, () => h(App)) }).mount('#app')
  }
} else {
  const { default: LauncherPage } = await import('./launcher/LauncherPage.vue')
  createApp({ render: () => h(TooltipProvider, () => h(LauncherPage)) }).mount('#app')
}
