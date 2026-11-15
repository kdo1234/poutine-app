import { poutineElectronLogger } from './logger'
import { currentIpcOp } from './trustedIpc'
import { setReadModelPerfNote, slowReadModelPerfMs, type ReadModelPerfEvent } from '../src/services/readModel/readModelPerf'

/** A git or LAN sync shorter than this is not a `perf.git_sync` line. */
export const slowGitSyncMs = 5_000

export type PerfEventName = 'perf.startup_ready' | 'perf.index_rebuild' | 'perf.catch_up' | ReadModelPerfEvent | 'perf.git_sync'

const countKey = /^count$|[a-z0-9]Count$/

let startupLogged = false

export function resetPerfLogForTests(): void {
  startupLogged = false
}

function countFields(counts: Record<string, number> | undefined): Record<string, number> {
  const fields: Record<string, number> = {}
  if (!counts) return fields
  for (const [key, value] of Object.entries(counts)) {
    if (typeof value === 'number' && Number.isFinite(value) && countKey.test(key)) fields[key] = value
  }
  return fields
}

/**
 * One perf line on main's logger. `op` is this invoke's id (`currentIpcOp`).
 * Search and list wait until past 250 ms; git sync past 5 s. Startup is once.
 * Only `durationMs`, numeric counts, and `op` are written.
 */
export function logPerfEvent(event: PerfEventName, details: { durationMs: number; counts?: Record<string, number> }): void {
  if (typeof details.durationMs !== 'number' || !Number.isFinite(details.durationMs) || details.durationMs < 0) return
  if (event === 'perf.startup_ready') {
    if (startupLogged) return
    startupLogged = true
  } else if (event === 'perf.search' || event === 'perf.list_query') {
    if (!(details.durationMs > slowReadModelPerfMs)) return
  } else if (event === 'perf.git_sync') {
    if (!(details.durationMs > slowGitSyncMs)) return
  }
  const op = currentIpcOp()
  poutineElectronLogger.info(event, {
    durationMs: details.durationMs,
    ...countFields(details.counts),
    ...(op === undefined ? {} : { op }),
  })
}

/**
 * A reader perf note forwarded on the index service log channel.
 * True for those events, so the host does not log the raw details.
 */
export function logServicePerf(event: string, details: Record<string, unknown> | undefined): boolean {
  if (event !== 'perf.search' && event !== 'perf.list_query') return false
  const durationMs = details?.durationMs
  const count = details?.count
  if (typeof durationMs === 'number' && Number.isFinite(durationMs)) {
    logPerfEvent(event, {
      durationMs,
      counts: typeof count === 'number' && Number.isFinite(count) ? { count } : undefined,
    })
  }
  return true
}

/** In-process reads (tests) log through the helper. The desktop reader posts instead. */
export function installReadModelPerfLog(): void {
  setReadModelPerfNote((event, durationMs, count) => {
    logPerfEvent(event, { durationMs, counts: { count } })
  })
}
