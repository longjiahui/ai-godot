/**
 * test_run：headless 跑项目内置测试（SceneTree 测试脚本）。
 * 判定 = 退出码 0 且输出含 TESTS 摘要且 failed == 0（三者缺一即 E_TEST_FAILED）。
 */

import path from 'node:path'
import type { GatewayConfig } from '../config'
import { assertProjectDir } from './project'
import type { ProjectRow } from '../db/repos'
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

export async function runProjectTests(
  cfg: GatewayConfig,
  project: ProjectRow,
  testScript = 'res://tests/test_runner.gd'
): Promise<TestRunResult> {
  assertProjectDir(project)
  const godotExe = resolveGodotExe(cfg)

  const run = await runGodot(godotExe, ['--headless', '--path', project.path, '--script', testScript], {
    timeoutMs: 120_000
  })

  const match = SUMMARY_RE.exec(run.stdout)
  const passed = match?.[1] !== undefined ? Number(match[1]) : -1
  const failed = match?.[2] !== undefined ? Number(match[2]) : -1

  if (run.code !== 0 || passed < 0 || failed < 0 || failed > 0) {
    throw new GatewayError(
      ErrorCode.TestFailed,
      `测试未通过（exit ${run.code}, passed=${String(passed)}, failed=${String(failed)}）: ${project.path}`,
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

export function testScriptPath(projectPath: string, resPath: string): string {
  return path.join(projectPath, resPath.replace(/^res:\/\//, '').replaceAll('/', path.sep))
}
