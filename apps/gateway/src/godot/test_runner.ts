/**
 * test_run：headless 跑项目内置测试（SceneTree 测试脚本）。
 * 判定 = 退出码 0 且输出含 TESTS 摘要且 failed == 0 且 passed > 0（缺一即 E_TEST_FAILED；
 * passed==0 视为「无有效测试」，不给假绿）。
 */

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { GatewayConfig } from '../config'
import { assertInside } from '../fs/jail'
import type { ActiveProject } from '../runtime'
import { ErrorCode, GatewayError } from '../errors'
import { resolveGodotExe, runGodot } from './bin'

export interface TestRunResult {
  passed: number
  failed: number
  exitCode: number
  durationMs: number
  stdoutTail: string
  stderrTail: string
}

const SUMMARY_RE = /TESTS:\s*(\d+)\s*passed,\s*(\d+)\s*failed/

/** boot 绑定项目目录校验（project.godot 存在且为目录）。 */
function assertProjectDir(project: ActiveProject): void {
  if (!existsSync(path.join(project.path, 'project.godot'))) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `项目目录缺 project.godot: ${project.path}`)
  }
  if (!statSync(project.path).isDirectory()) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `项目路径不是目录: ${project.path}`)
  }
}

export async function runProjectTests(
  cfg: GatewayConfig,
  project: ActiveProject,
  testScript = 'res://tests/test_runner.gd'
): Promise<TestRunResult> {
  assertProjectDir(project)
  const scriptFsPath = resolveTestScriptPath(project.path, testScript)
  if (!existsSync(scriptFsPath)) {
    throw new GatewayError(ErrorCode.ProjectInvalid, `测试脚本不存在: ${testScript}`)
  }
  const godotExe = resolveGodotExe(cfg)

  const run = await runGodot(godotExe, ['--headless', '--path', project.path, '--script', testScript], {
    timeoutMs: 120_000
  })

  const match = SUMMARY_RE.exec(run.stdout)
  const passed = match?.[1] !== undefined ? Number(match[1]) : -1
  const failed = match?.[2] !== undefined ? Number(match[2]) : -1

  if (run.code !== 0 || passed < 0 || failed < 0 || failed > 0 || passed === 0) {
    throw new GatewayError(
      ErrorCode.TestFailed,
      `测试未通过（exit ${run.code}, passed=${String(passed)}, failed=${String(failed)}；passed==0 视为无有效测试）: ${project.path}`,
      {
        stdoutTail: run.stdout.slice(-4000),
        stderrTail: run.stderr.slice(-2000)
      }
    )
  }

  return {
    passed,
    failed,
    exitCode: run.code,
    durationMs: run.durationMs,
    stdoutTail: run.stdout.slice(-4000),
    stderrTail: run.stderr.slice(-2000)
  }
}

/** 模板内测试脚本约定路径（docs 同步此约定）。 */
export const TEMPLATE_TEST_SCRIPT = 'res://tests/test_runner.gd'

/**
 * R7：测试脚本必须是项目内 res:// 路径（拒绝绝对路径/盘符，防项目外任意 GDScript 执行），
 * 映射回文件系统路径后再过 jail（`res://../` 逃逸在此拦截）。
 */
export function resolveTestScriptPath(projectPath: string, testScript: string): string {
  if (!testScript.startsWith('res://')) {
    throw new GatewayError(ErrorCode.BadRequest, `testScript 必须是 res:// 开头的项目内路径: ${testScript}`)
  }
  const rel = testScript.slice('res://'.length)
  return assertInside(projectPath, path.join(projectPath, rel.replaceAll('/', path.sep)))
}

export function testScriptPath(projectPath: string, resPath: string): string {
  return path.join(projectPath, resPath.replace(/^res:\/\//, '').replaceAll('/', path.sep))
}
