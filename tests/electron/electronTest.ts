import { copyFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { test as base } from '@playwright/test'
import { assertNoRefusedSpecDials, takeRefusedSpecDials } from '../support/socketGuard'
import { writeFailureReport } from '../support/failureCapture'
import { reapAppsLaunchedHere } from './appRegistry'
import { drainInvariantViolations, drainLaunchedCaptures } from './electronHarness'

export { expect } from '@playwright/test'

/**
 * `test` for the Electron e2e specs: an auto fixture kills any app a test launched and did
 * not close — after a timeout, a failed hook or a forgotten `close()` — so no test app is
 * ever left running (tests/electron/appRegistry.ts). Specs import `test`/`expect` from here.
 */
export const test = base.extend<{ reapAbandonedApps: void; invariantMonitors: void; failureCapture: void; socketGuard: void }>({
  // A dial the spec's socket guard refused fails the test even when the spec swallowed the error (tests/support/socketGuard.ts).
  socketGuard: [async ({ browserName }, use, testInfo) => {
    void browserName
    takeRefusedSpecDials()
    await use()
    assertNoRefusedSpecDials(testInfo.title)
  }, { auto: true }],
  // Every app a test launches runs the debug-only invariant monitors; closing it collects
  // their violations (electronHarness.ts). A passing test that recorded one fails here.
  invariantMonitors: [async ({ browserName }, use, testInfo) => {
    void browserName
    drainInvariantViolations()
    await use()
    const violations = drainInvariantViolations()
    if (violations.length > 0 && testInfo.status === 'passed') {
      throw new Error(`"${testInfo.title}" broke ${violations.length} app invariant(s) (src/app/devInvariants.ts, electron/devInvariants.ts):\n${violations.map((violation) => `- [${violation.process}] ${violation.invariant}: ${violation.message} ${JSON.stringify(violation.details)}`).join('\n')}`)
    }
  }, { auto: true }],
  reapAbandonedApps: [async ({ browserName }, use, testInfo) => {
    void browserName
    const startedAt = Date.now()
    await use()
    const reaped = reapAppsLaunchedHere(`after "${testInfo.title}" (${testInfo.status ?? 'unknown'})`, startedAt)
    if (reaped.length > 0 && testInfo.status === testInfo.expectedStatus && testInfo.status === 'passed') {
      throw new Error(`"${testInfo.title}" left ${reaped.length} app(s) running (pid ${reaped.map((app) => app.pid).join(', ')}); call app.close() in the test or its hooks.`)
    }
  }, { auto: true }],  // Declared last, so it tears down first, while a failed test's apps are still alive: a failed or
  // timed-out test keeps each launched app's window trace, main-process log tail and renderer-crash
  // reason under test-results/electron/<test>/ (docs/testing-strategy.md); a passing one keeps nothing.
  failureCapture: [async ({ browserName }, use, testInfo) => {
    void browserName
    drainLaunchedCaptures()
    await use()
    const captures = drainLaunchedCaptures()
    const failed = testInfo.status !== testInfo.expectedStatus
    for (const capture of captures) {
      await capture.stopTrace()
      if (failed) {
        writeFailureReport(testInfo.outputDir, capture)
        if (capture.traceFile) copyFileSync(capture.traceFile, testInfo.outputPath(`${basename(capture.traceFile, '.zip')}-trace.zip`))
      }
      if (capture.traceFile) rmSync(capture.traceFile, { force: true })
    }
  }, { auto: true }],
})
