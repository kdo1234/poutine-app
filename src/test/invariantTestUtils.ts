import { expect, vi } from 'vitest'
import { activeInvariantMonitor, startInvariantMonitors, type InvariantMonitor, type InvariantMonitorOptions } from '../app/devInvariants'
import type { InvariantId, InvariantViolation } from '../platform/devInvariantTypes'

/**
 * The invariant monitors (src/app/devInvariants.ts) for vitest app-shell integration
 * tests: `setupAppTestLifecycle()` (src/test/appTestUtils.tsx) starts them before each
 * test and fails the test on any violation. Tests that seed a bad state on purpose call
 * `allowInvariantViolations(...)`.
 *
 * Checks on here: blank object overwrites, window errors, unhandled rejections and
 * error-boundary trips. The idle-write and commit checks need real time
 * and a real git layer: the Electron and Playwright e2e suites run those.
 */

const testOptions: InvariantMonitorOptions = {
  checks: { idle: false, commits: false },
  tickMs: 60_000,
  recordDiagnostics: false,
  mainBridge: null,
}

let allowed = new Set<InvariantId>()

export function installInvariantMonitorsForTest(options: InvariantMonitorOptions = {}): InvariantMonitor {
  activeInvariantMonitor()?.stop()
  Reflect.deleteProperty(window, '__poutineInvariantViolations')
  allowed = new Set()
  return startInvariantMonitors({ ...testOptions, ...options, checks: { ...testOptions.checks, ...options.checks } })
}

/** Settles and stops the running monitors; returns what they recorded (all of it). */
export async function stopInvariantMonitors(): Promise<InvariantViolation[]> {
  const monitor = activeInvariantMonitor()
  if (!monitor) return []
  vi.useRealTimers()
  try {
    return await monitor.settle({ timeoutMs: 6_000 })
  } finally {
    monitor.stop()
  }
}

/** Fails on any of `violations` this test did not allow. */
export function expectNoUnexpectedInvariantViolations(violations: InvariantViolation[]) {
  const found = violations.filter((violation) => !allowed.has(violation.invariant))
  allowed = new Set()
  expect(found.map(({ invariant, message, details }) => `${invariant}: ${message} ${JSON.stringify(details)}`), 'invariant violations (src/app/devInvariants.ts)').toEqual([])
}
