import type { ShellApi } from './index'

declare global {
  interface Window {
    shell: ShellApi
  }
}

export {}
