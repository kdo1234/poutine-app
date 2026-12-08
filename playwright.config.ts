import { defineConfig, devices } from '@playwright/test'
import { withSocketGuard } from './tests/support/socketGuard'
import { browserWorkers, reuseDevServer, worktreePort } from './tests/support/worktreePort'

// Stable per checkout, different per worktree (tests/support/worktreePort.ts).
const port = worktreePort(4273, process.cwd(), process.env.POUTINE_PLAYWRIGHT_PORT)

export default defineConfig(withSocketGuard({
  testDir: './tests/playwright',
  timeout: 30_000,
  // Capped: parallel browsers hold WindowServer surfaces (tests/support/worktreePort.ts).
  workers: browserWorkers(),
  // Stops the run before WindowServer runs out of window surfaces (tests/support/surfaceGuard.ts).
  globalSetup: ['./tests/support/surfaceGuardSetup.ts', './scripts/lib/playwrightChromiumGlobalSetup.mjs', './scripts/lib/runTempRootGlobalSetup.mjs', './scripts/lib/playwrightWarmupGlobalSetup.mjs'],
  // A hang fails the run instead of stalling it.
  globalTimeout: 20 * 60_000,
  expect: {
    timeout: 5_000,
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // Playwright's own Chromium, not the installed Google Chrome (`channel: 'chrome'`): Chrome
    // starts GoogleUpdater (`--wake-all`) and its crashpad handler, which inherit the browser's
    // stderr and outlive it, so Playwright's wait for the browser's stdio to close never ended and
    // every worker that launched Chrome hung for 5 min at teardown (the run then failed).
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    // Same prerequisites as `npm run dev`/`build`: the Learn kernel needs the vendored,
    // gitignored Pyodide set (public/pyodide, fetched once and sha256-checked by learn:vendor)
    // and the built Learn pack the kernel worker loads (learn:pack:build).
    command: `npm run -s learn:vendor && npm run -s learn:pack:build && npx vite --host 127.0.0.1 --port ${port}`,
    // Not a `VAR=1 command` prefix: Windows starts this through cmd.exe, which has none.
    env: { POUTINE_DEVICE_INDEX_HARNESS: '1' },
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: reuseDevServer(),
    timeout: 300_000,
  },
  projects: [
    {
      name: 'visual',
      testMatch: /.*\.visual\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
    },
    {
      name: 'e2e',
      testMatch: /.*\.e2e\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1100, height: 760 } },
    },
  ],
}))
