#!/usr/bin/env node
// What the CI runner must have before the unit and Swift steps. The tests already
// fail on purpose when a requirement is missing (src/test/skipPolicy.ts, TestSkip.swift).
// This step provides the ones the runner does not ship: python3, git daemon, the
// sandbox helper, the pinned CPython, and PoutineLanSyncHelper. It does not skip.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandboxTestEnvironment } from '../electron/testFixtures/sandboxTestRuntime.ts'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Names of requirements `present` does not have. */
export function missingCiTools(present) {
  const missing = []
  if (!present.python3) missing.push('python3')
  if (!present.gitDaemon) missing.push('git daemon')
  return missing
}

function toolWorks(command, args) {
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

export async function provideCiRuntime(present) {
  const missing = missingCiTools(present)
  if (missing.length) {
    throw new Error(`CI must provide ${missing.join(' and ')} (brew install python git). A test that needs a missing one fails on purpose.`)
  }
  // The sandbox vitest builds this helper and downloads the pinned runtime itself.
  // Doing it here makes a missing toolchain or a failed download fail this step,
  // and the tests then find both already in place.
  const environment = await sandboxTestEnvironment()
  if (environment.skip) {
    throw new Error(`CI must provide the sandbox helper and the pinned CPython: ${environment.skip}`)
  }
  // The Bluetooth helper test target depends on PoutineLanSyncHelper, so `swift test`
  // builds it in the same products directory as the xctest. Build it here too, so a
  // runner that never compiled it still has the binary before the Swift step.
  run('swift', ['build', '--package-path', join(repoRoot, 'mac/BluetoothSyncHelper'), '--disable-automatic-resolution', '--product', 'PoutineLanSyncHelper'])
  const helper = join(repoRoot, 'mac/BluetoothSyncHelper/.build/debug/PoutineLanSyncHelper')
  if (!existsSync(helper)) throw new Error(`PoutineLanSyncHelper was not built at ${helper}`)
  console.log(`python3 and git daemon are present`)
  console.log(`sandbox helper ${environment.launcher.helper}`)
  console.log(`pinned CPython ${environment.launcher.python}`)
  console.log(`LAN sync helper ${helper}`)
}

if (import.meta.main) {
  provideCiRuntime({
    python3: toolWorks('python3', ['--version']),
    gitDaemon: toolWorks('git', ['daemon', '--help']),
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
