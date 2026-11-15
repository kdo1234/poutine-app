import { test as base, type Page } from '@playwright/test'

export { expect } from '@playwright/test'
import { assertNoRefusedSpecDials, takeRefusedSpecDials } from '../support/socketGuard'

/**
 * `test` for the web e2e and mobile WebKit specs: the app runs the debug-only invariant
 * monitors (src/app/devInvariants.ts; always on under the Vite dev server), and this auto
 * fixture fails a passing test when they recorded a violation. A spec that breaks an
 * invariant on purpose calls `allowInvariantViolations(testInfo, 'idle-write', …)`.
 */

type AppInvariantViolation = { invariant: string; message: string; process: string; details: Record<string, unknown> }

const allowedAnnotation = 'invariant-allowed'

export function allowInvariantViolations(testInfo: { annotations: Array<{ type: string; description?: string }> }, ...invariants: string[]) {
  for (const invariant of invariants) testInfo.annotations.push({ type: allowedAnnotation, description: invariant })
}

/** Waits for the page's monitors to settle and returns what they recorded (null when the app never started them). */
export async function appInvariantViolations(page: Page): Promise<AppInvariantViolation[] | null> {
  if (page.isClosed()) return null
  const settled = page.evaluate(async () => {
    const monitors = (window as unknown as { __poutineInvariants?: { settle: () => Promise<unknown[]> } }).__poutineInvariants
    return monitors ? await monitors.settle() as AppInvariantViolation[] : null
  }).catch(() => null)
  // settle() is bounded (20 s); a page too busy to answer at all is itself a finding.
  const timedOut: AppInvariantViolation[] = [{ invariant: 'settle-timeout', message: 'the invariant monitors did not settle within 25 s (a busy loop in the page?)', process: 'renderer', details: {} }]
  return await Promise.race([settled, new Promise<AppInvariantViolation[]>((resolve) => { setTimeout(() => resolve(timedOut), 25_000).unref() })])
}

export const test = base.extend<{ invariantMonitors: void; socketGuard: void }>({
  // A dial the spec's socket guard refused fails the test even when the spec swallowed the error (tests/support/socketGuard.ts).
  socketGuard: [async ({ browserName }, use, testInfo) => {
    void browserName
    takeRefusedSpecDials()
    await use()
    assertNoRefusedSpecDials(testInfo.title)
  }, { auto: true }],
  invariantMonitors: [async ({ page }, use, testInfo) => {
    await use()
    if (testInfo.status !== 'passed') return
    const found = await appInvariantViolations(page)
    if (!found) return
    const allowed = new Set(testInfo.annotations.filter((annotation) => annotation.type === allowedAnnotation).map((annotation) => annotation.description))
    const unexpected = found.filter((violation) => !allowed.has(violation.invariant))
    if (unexpected.length > 0) {
      throw new Error(`"${testInfo.title}" broke ${unexpected.length} app invariant(s) (src/app/devInvariants.ts):\n${unexpected.map((violation) => `- ${violation.invariant}: ${violation.message} ${JSON.stringify(violation.details)}`).join('\n')}`)
    }
  }, { auto: true }],
})
