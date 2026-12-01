/**
 * 亮暗主题（localStorage 持久，launcher / workspace 两页共享；启动恢复）。
 */

import { ref } from 'vue'

const THEME_KEY = 'anfogame.theme'

const isDark = ref(localStorage.getItem(THEME_KEY) !== 'light')
document.documentElement.classList.toggle('dark', isDark.value)

export function useTheme() {
  function toggleTheme(): void {
    isDark.value = !isDark.value
    document.documentElement.classList.toggle('dark', isDark.value)
    localStorage.setItem(THEME_KEY, isDark.value ? 'dark' : 'light')
  }
  return { isDark, toggleTheme }
}
