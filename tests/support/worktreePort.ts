import { createHash } from 'node:crypto'

/**
 * A dev-server port that is stable for one checkout but differs between worktrees, so
 * parallel Playwright runs in different worktrees neither collide nor silently reuse
 * another worktree's server (which would test another branch's code). An explicit
 * env override always wins. Range: base .. base + 399.
 */
export function worktreePort(base: number, cwd: string = process.cwd(), override?: string): number {
  if (override && Number.isFinite(Number(override))) return Number(override)
  const hash = createHash('sha256').update(cwd).digest()
  return base + (hash.readUInt16BE(0) % 400)
}

/** Reuse an already-running server only when explicitly asked (never implicitly). */
export function reuseDevServer(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.POUTINE_PLAYWRIGHT_REUSE_SERVER === '1'
}

// Each Playwright browser worker holds WindowServer surfaces for its pages. At the default
// (half the cores: 9 on an 18-core Mac) the mobile suite took the system from ~530 to 1,780+
// surfaces in 25 s, and WindowServer aborted on a failed surface allocation
// mid-suite, ending the login session. 3 workers peak near 1,365 and release back to baseline.
// POUTINE_PLAYWRIGHT_WORKERS can lower the count, never raise it past the cap (TEST-2).
const maxBrowserWorkers = 3

export function browserWorkers(env: NodeJS.ProcessEnv = process.env): number {
  const requested = Number(env.POUTINE_PLAYWRIGHT_WORKERS)
  return Number.isInteger(requested) && requested > 0 ? Math.min(requested, maxBrowserWorkers) : maxBrowserWorkers
}

/**
 * The worker count a run actually got (Playwright's resolved `config.workers`, which a CLI
 * `--workers` overrides) must stay within the cap: global setup calls this, so
 * `--workers=8` fails at once instead of exhausting WindowServer surfaces (TEST-2).
 */
export function assertWorkerCap(workers: number, cap: number = maxBrowserWorkers) {
  if (workers > cap) {
    throw new Error(`TEST-2: ${workers} workers exceed the cap of ${cap} window-creating workers; run with --workers=${cap} or fewer (tests/support/worktreePort.ts).`)
  }
}
