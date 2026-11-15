// The up-front quiet-CPU wait of the wall-clock bench step (the `slow-bench` project; the files are
// scripts/lib/slowTests.mjs `benchFiles`). The gate has no quiet retry: a failed test fails its
// step, and a test that passes on a rerun is a flake to write up (docs/testing-strategy.md,
// "Timing tests"). The vitest quiet retry hid electron/indexService/indexService.load.test.ts
// failing under load (VITEST-RETRY); the Swift one went first (SWIFT-RETRY).
import { cpus, loadavg } from 'node:os'

/** The CPU is quiet when the 1-minute load average is under this share of the logical cores. */
export const quietLoadShare = 0.6
/**
 * The longest any quiet wait lasts: one minute, then the step runs anyway. Other slots' gates and
 * builds keep the load average (a lagging 1-minute figure) over the limit for long stretches, so a
 * longer wait mostly ran out and then ran anyway.
 */
export const quietWaitMs = 60_000

export function quietLoadLimit(cores = cpus().length) {
  return cores * quietLoadShare
}

const defaultSleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

/**
 * Waits until the 1-minute load is under the limit, for up to `maxMs`; prints
 * `waiting for a quiet CPU (load X, quiet under L on N cores)` at once and then every `reportMs`. At the limit it returns
 * `timedOut: true` and the caller runs anyway. `readLoad`, `sleep` and `now` are seams for tests.
 */
export async function waitForQuietCpu({ readLoad = () => loadavg()[0], cores = cpus().length, log = console.log, sleep = defaultSleep, now = Date.now, maxMs = quietWaitMs, pollMs = 5_000, reportMs = 60_000, label = '' } = {}) {
  const limit = quietLoadLimit(cores)
  const first = readLoad()
  // Already quiet: waitedMs is 0 with no clock read. Two now() calls a millisecond apart
  // reported a wait on a machine that never slept.
  if (first < limit) return { waitedMs: 0, load: first, timedOut: false }
  const started = now()
  let reportedAt = null
  let load = first
  while (load >= limit) {
    if (now() - started >= maxMs) {
      log(`gate: CPU still busy after ${Math.round(maxMs / 1000)} s (load ${load.toFixed(1)}, quiet under ${limit.toFixed(1)}); running ${label || 'the step'} anyway`)
      return { waitedMs: now() - started, load, timedOut: true }
    }
    if (reportedAt === null || now() - reportedAt >= reportMs) {
      // The limit, not the core count: "load 14.2/18" read as under the limit while 10.8 was.
      log(`waiting for a quiet CPU (load ${load.toFixed(1)}, quiet under ${limit.toFixed(1)} on ${cores} cores)${label ? ` before ${label}` : ''}`)
      reportedAt = now()
    }
    await sleep(pollMs)
    load = readLoad()
  }
  return { waitedMs: now() - started, load, timedOut: false }
}
