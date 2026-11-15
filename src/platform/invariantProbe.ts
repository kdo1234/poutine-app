/**
 * Debug-only invariant monitors — the always-bundled half (docs/testing-strategy.md,
 * "Invariant monitors"): the gate main.tsx checks before it loads the monitors
 * (src/app/devInvariants.ts, a lazy chunk the production app never fetches) and a no-op
 * probe the app calls at the few boundaries the platform API does not see.
 */

import type { PlatformApi } from './platformApiTypes'

export type InvariantProbeEvent =
  /** iOS: an auto-commit after a vault write finished (`ok: false` when it failed). */
  | { type: 'commit'; root: string; ok: boolean }
  /** Something that legitimately writes without a person's input just started or ran (sync, a scheduled job). */
  | { type: 'activity'; source: string }
  /** A vault (primary or mounted) finished booting or reloading: its index is expected to match it from now on. */
  | { type: 'vault-ready'; root: string }
  /** WorkspaceErrorBoundary caught a render error. */
  | { type: 'render-error'; region: string; message: string }

/** What Electron main's preload exposes as `window.poutine.invariantMonitors`. */
export type InvariantMonitorBridge = NonNullable<PlatformApi['invariantMonitors']>

let probeSink: ((event: InvariantProbeEvent) => void) | null = null

export function emitInvariantProbe(event: InvariantProbeEvent) {
  probeSink?.(event)
}

/** Monitors only: receive probe events (null stops). */
export function setInvariantProbeSink(sink: ((event: InvariantProbeEvent) => void) | null) {
  probeSink = sink
}

/**
 * Whether this run loads the invariant monitors: Vite dev servers (`npm run dev`, the
 * web and mobile Playwright suites), dev-bundled/dev-live mobile builds (simulator runs),
 * `VITE_POUTINE_INVARIANTS=1`, and the built desktop app when Electron main runs them
 * (`POUTINE_INVARIANTS=1`: the Electron e2e harness and `npm run dev:temp`). Production
 * builds never do; `VITE_POUTINE_INVARIANTS=0` turns them off anywhere.
 */
export function invariantMonitorsRequested(): boolean {
  const env = import.meta.env
  if (env.VITE_POUTINE_INVARIANTS === '0') return false
  if (env.DEV || env.VITE_POUTINE_INVARIANTS === '1') return true
  if (env.VITE_POUTINE_BUILD_MODE === 'dev-bundled' || env.VITE_POUTINE_BUILD_MODE === 'dev-live') return true
  return typeof window !== 'undefined' && window.poutine?.invariantMonitors?.enabled === true
}
