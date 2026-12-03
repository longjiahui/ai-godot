/**
 * Godot 二进制解析与受限进程执行。
 * 通用有界执行（TailBuffer / killProcessTree / runBounded）已抽取到 src/exec/bounded.ts
 * （sand3d runner 等复用）；本文件保留 Godot 专属解析与 runGodot 薄包装（label='Godot'），
 * 并 re-export 通用件维持既有导入面（supervisor / tests）。
 * R6：只按显式 PID 终止（Windows 连带子进程树）；超时必杀并抛 E_TIMEOUT，不永久悬挂。
 */

import { existsSync } from 'node:fs'
import { ErrorCode, GatewayError } from '../errors'
import { runBounded, type RunResult } from '../exec/bounded'
import type { GatewayConfig } from '../config'

export { TailBuffer, killProcessTree, runBounded } from '../exec/bounded'
export type { RunResult } from '../exec/bounded'

export function resolveGodotExe(cfg: GatewayConfig): string {
  if (!existsSync(cfg.godotExe)) {
    throw new GatewayError(
      ErrorCode.GodotMissing,
      `Godot 可执行文件不存在: ${cfg.godotExe}（可用 ANFOGAME_GODOT_EXE 覆盖；参见 README「环境要求」）`
    )
  }
  return cfg.godotExe
}

/** 有界运行一个 Godot 命令（import / 测试 / boot 冒烟）。错误文案 label 固定 Godot。 */
export async function runGodot(
  godotExe: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {}
): Promise<RunResult> {
  return runBounded(godotExe, args, { ...opts, label: 'Godot' })
}
