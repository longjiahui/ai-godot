import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { dialogsPlugin } from '@anfo/vite-dialogs-plugin'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    plugins: [
      // @cline 系为 ESM-only，main 输出 CJS——必须 bundle 进产物，不可 externalize（P0 实测：
      // @cline/agents 被 externalize 后运行时 ERR_PACKAGE_PATH_NOT_EXPORTED）。
      // @anfogame/gateway / openapi-fetch 同理：ESM-only 或 TS 源码，external 后 require 无法加载。
      externalizeDepsPlugin({ exclude: ['@cline/sdk', '@cline/agents', '@anfogame/gateway', 'openapi-fetch'] })
    ],
    build: {
      rollupOptions: {
        // rect-worker：窗口手术 FFI 独立线程入口（SetWindowPos 同步跨进程消息会阻塞
        // 主进程消息泵——M2/M3 挂死根治），产物 out/main/rect-worker.js 与 index.js 同目录
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'rect-worker': resolve(__dirname, 'src/main/win32/rect-worker.ts')
        }
      }
    },
    resolve: {
      alias: {
        // 遥测显式关闭：optional peer posthog-node 以 fail-fast stub 顶替，不装真实遥测包
        'posthog-node': resolve(__dirname, 'src/main/chat/posthog-stub.ts')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    plugins: [
      vue(),
      // Tailwind v4：亮暗双主题令牌定义在 src/renderer/src/assets/main.css
      tailwindcss(),
      // 对话框/抽屉虚拟模块：src/renderer/src/dialogs 下 *Dialog.vue / *Drawer.vue 自动登记为
      // dialogs.Xxx() 类型安全调用；dialogs.d.ts 由插件在 dev/build 启动时生成（随产物提交）
      dialogsPlugin({
        dir: resolve(__dirname, 'src/renderer/src/dialogs'),
        dts: resolve(__dirname, 'src/renderer/src/dialogs.d.ts')
      })
    ],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        // @assistant-ui/vue 免 React 路径：react alias 到 tap standalone-shim（仅 renderer 段，
        // 走包 exports 解析；main/preload 不动——vue.md §4）
        react: '@assistant-ui/tap/standalone-shim',
        'react/compiler-runtime': '@assistant-ui/tap/standalone-shim/compiler-runtime'
      }
    }
  }
})
