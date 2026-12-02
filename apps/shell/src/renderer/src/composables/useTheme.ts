/**
 * 亮暗主题（localStorage 持久，launcher / workspace 两页共享；启动恢复）。
 * 唯一写入入口 = setTheme（设置对话框常规页选择）；html.dark 类与持久化同步更新。
 */

import { ref } from 'vue'

const THEME_KEY = 'anfogame.theme'

const isDark = ref(localStorage.getItem(THEME_KEY) !== 'light')
document.documentElement.classList.toggle('dark', isDark.value)

export function useTheme() {
  function setTheme(dark: boolean): void {
    isDark.value = dark
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light')
  }
  return { isDark, setTheme }
}
