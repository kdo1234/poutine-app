import type { FullConfig } from '@playwright/test'
import { startRunnerSurfaceGuard } from './surfaceGuard'
import { assertWorkerCap } from './worktreePort'

// Global setup for the window-creating runners (TEST-2): the Playwright browser suites and the
// perf runner. It refuses a run whose resolved worker count exceeds the cap (a CLI --workers
// overrides the config's), then stops the run before WindowServer runs out of window
// surfaces. The returned function is the teardown.
export default function surfaceGuardSetup(config?: Pick<FullConfig, 'workers'>) {
  if (config && typeof config.workers === 'number') assertWorkerCap(config.workers)
  return startRunnerSurfaceGuard()
}
