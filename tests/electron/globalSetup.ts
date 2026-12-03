import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repoRoot } from './electronHarness'
import { reapRegisteredApps } from './appRegistry'
import type { FullConfig } from '@playwright/test'
import { startRunnerSurfaceGuard } from '../support/surfaceGuard'
import { assertWorkerCap } from '../support/worktreePort'
import { sweepStaleE2eRoots } from '../support/staleTempRoots'

// Builds main + preload + renderer once per run, and on macOS the speech helper and
// the LAN sync helper (incremental debug builds, unsigned) so the helper specs and
// the sync-conflict specs test the current sources. A stale LAN helper predates the
// save-commit conflict path and fails those specs. POUTINE_E2E_SKIP_BUILD=1 reuses
// out/ + dist/ + the existing helper builds.
export default function globalSetup(config?: Pick<FullConfig, 'workers'>) {
  // A CLI --workers overrides the config's 1: refuse a run past the cap (TEST-2).
  if (config && typeof config.workers === 'number') assertWorkerCap(config.workers)
  // Stops the run before WindowServer runs out of window surfaces (tests/support/surfaceGuard.ts).
  startRunnerSurfaceGuard()
  // Workers inherit this: the global teardown kills whatever this run leaves registered.
  process.env.POUTINE_E2E_RUN_ID = `${process.pid}-${Date.now()}`
  // Apps an earlier, crashed or killed run left behind.
  reapRegisteredApps('before the run (left by an earlier run)')
  // Temp roots of earlier runs that kept theirs (POUTINE_E2E_KEEP=1) or died before teardown.
  sweepStaleE2eRoots(tmpdir())
  if (process.env.POUTINE_E2E_SKIP_BUILD === '1') return
  // Learn listening audio: fill public/learn-audio from the shared cache before the build copies
  // public/ into the app (never renders; listening.e2e.ts skips its audio test when nothing is cached).
  spawnSync(process.execPath, ['scripts/learn-audio-build.mjs', '--materialise'], { cwd: repoRoot, stdio: 'inherit' })
  const result = spawnSync(process.execPath, ['node_modules/electron-vite/bin/electron-vite.js', 'build'], { cwd: repoRoot, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`electron-vite build failed with ${result.status}`)
  if (process.platform !== 'darwin') return
  const packagePath = join(repoRoot, 'mac/BluetoothSyncHelper')
  for (const product of ['PoutineSpeechHelper', 'PoutineLanSyncHelper']) {
    const helper = spawnSync('/usr/bin/swift', ['build', '--package-path', packagePath, '--product', product], { cwd: repoRoot, stdio: 'inherit' })
    if (helper.status !== 0) throw new Error(`${product} build failed with ${helper.status}`)
  }
}
