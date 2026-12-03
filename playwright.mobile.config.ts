import { defineConfig, devices } from '@playwright/test'
import { withSocketGuard } from './tests/support/socketGuard'
import { browserWorkers, reuseDevServer, worktreePort } from './tests/support/worktreePort'

// Mobile layout tests: the mobile bundle (vite.mobile.config.ts) in Playwright WebKit at
// iPhone/iPad viewports, with the Capacitor bridge faked by tests/playwright/mobileHarness.ts.
// No simulator, native code or network. Run with `npm run test:e2e:mobile`.
// Stable per checkout, different per worktree (tests/support/worktreePort.ts).
const port = worktreePort(4275, process.cwd(), process.env.POUTINE_PLAYWRIGHT_MOBILE_PORT)

export default defineConfig(withSocketGuard({
  testDir: './tests/playwright',
  testMatch: /.*\.mobile\.spec\.ts/,
  // Capped: parallel WebKit pages hold WindowServer surfaces (tests/support/worktreePort.ts).
  workers: browserWorkers(),
  // Stops the run before WindowServer runs out of window surfaces (tests/support/surfaceGuard.ts).
  globalSetup: ['./tests/support/surfaceGuardSetup.ts', './scripts/lib/playwrightWebkitGlobalSetup.mjs', './scripts/lib/runTempRootGlobalSetup.mjs'],
  // The first request makes Vite pre-bundle dependencies for the mobile graph.
  timeout: 120_000,
  // A hang fails the run instead of stalling it (the suite takes a few minutes).
  globalTimeout: 20 * 60_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // No screencast in the trace: WebKit's trace screenshots leave window surfaces (IOSurfaces)
    // behind that outlive the browser by 1–2 h (agent-walk-regressions: +135..+183 per run held,
    // vs +14 without; iphone-ux tripped the surface guard). A failed test still keeps its trace's
    // action log and DOM snapshots, plus the failure screenshot below.
    trace: { mode: 'retain-on-failure', screenshots: false },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx vite --config vite.mobile.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    // Not a `VAR=1 command` prefix: Windows starts this through cmd.exe, which has none.
    env: { POUTINE_DEVICE_INDEX_HARNESS: '1' },
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: reuseDevServer(),
    timeout: 300_000,
  },
  // `isMobile: false` keeps the device viewport, touch and user agent but uses WebKit's
  // desktop input path: mobile WebKit in Playwright has no wheel/scroll input, which the
  // scroll-chaining regression tests need.
  projects: [
    {
      name: 'iphone',
      use: { ...devices['iPhone 15 Pro Max'], isMobile: false },
    },
    {
      name: 'ipad',
      use: { ...devices['iPad Pro 11'], isMobile: false },
    },
  ],
}))
