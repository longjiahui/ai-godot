import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    plugins: [
      // @cline/sdk 为 ESM-only，main 输出 CJS——必须 bundle 进产物，不可 externalize（P0-1 验证项）
      externalizeDepsPlugin({ exclude: ['@cline/sdk'] })
    ],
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
    plugins: [vue()],
    resolve: {
      alias: {
        // @assistant-ui/vue 免 React 路径：react alias 到 tap standalone-shim（仅 renderer 段，
        // 走包 exports 解析；main/preload 不动——vue.md §4）
        react: '@assistant-ui/tap/standalone-shim',
        'react/compiler-runtime': '@assistant-ui/tap/standalone-shim/compiler-runtime'
      }
    }
  }
})
