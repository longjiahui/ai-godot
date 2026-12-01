import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** shadcn-vue 约定的类名合并工具（后续 `shadcn-vue add` 的组件引用 @/lib/utils）。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
