import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** shadcn-vue 组件类合并（clsx + tailwind-merge）——组件层基建（Lyra token 之上的 shadcn-vue 实现）。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
