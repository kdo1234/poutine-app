import type { MirrorLink, MirrorRunSummary } from '../../domain/trackerMirror/mirrorTypes'
import { backoffDelayMs, type BackoffPolicy } from '../../domain/backoff'
import { logRuntimeError } from '../logger'
import { nowMs } from '../../domain/dateKeys'

/**
 * The tracker mirror poller (poll every 5 minutes while the
 * app is open, plus "Sync Now"; each linked project names the device that
 * runs its mirror and only that device polls).
 *
 * A tick runs every due link that this device runs, one at a time. Between
 * hourly full listings a run is incremental from the last remote cursor;
 * "Sync Now" always runs a full listing. Failures back off exponentially
 * (5, 10, 20… minutes, capped at an hour) and a rate limit waits at least as
 * long as the tracker asked. The poll state is device-local (never synced).
 *
 * Within one device, one window per vault runs the mirror: the run lease
 * (`acquireRunLease`, the scheduler's device-local lease with its own purpose)
 * is taken before a poll runs any link, renewed between links and while a run
 * is in flight; another window's poll runs nothing and its "Sync Now" refuses.
 */
export const trackerMirrorPollIntervalMs = 5 * 60_000
export const trackerMirrorFullSyncEveryMs = 60 * 60_000
export const trackerMirrorMaxBackoffMs = 60 * 60_000
/** After a failed run: the poll interval, doubling per failure in a row up to an hour; it never gives up. */
const trackerMirrorFailureBackoff: BackoffPolicy = { retries: Number.POSITIVE_INFINITY, baseMs: trackerMirrorPollIntervalMs, maxMs: trackerMirrorMaxBackoffMs }
/**
 * The shortest wait between checks. The service sleeps until the next link
 * that runs here is due (never longer than the poll interval, so a link added
 * on another device is picked up within 5 minutes); with no such link it
 * re-checks once per poll interval instead of reading the link and state
 * files every tick in an idle app.
 */
export const trackerMirrorTickMs = 30_000
/** How often a run in flight renews the run lease (its TTL is 5 minutes). */
const trackerMirrorLeaseHeartbeatMs = 60_000
export const trackerMirrorLeaseHeldMessage = 'Another Poutine window on this device runs the tracker mirror for this vault; use Sync now there.'

/**
 * The poll state is stamped by this device's clock. A nextRunAt further ahead
 * than any wait the poller sets itself (the longest backoff or the tracker's
 * Retry-After, plus a poll interval) — or a lastFullSyncAt in the future — was
 * stamped by a clock that was ahead and has since been corrected: it is due now,
 * instead of pausing the mirror until real time catches up with it.
 */
export function trackerMirrorPollDue(state: TrackerMirrorDeviceState | undefined, now: number): boolean {
  const nextRunAt = state?.nextRunAt
  if (nextRunAt === undefined || now >= nextRunAt) return true
  const longestWait = Math.max(trackerMirrorMaxBackoffMs, state?.lastSummary?.retryAfterMs ?? 0) + trackerMirrorPollIntervalMs
  return nextRunAt - now > longestWait
}

function fullSyncDue(state: TrackerMirrorDeviceState, now: number): boolean {
  if (!state.remoteCursor || state.lastFullSyncAt === undefined) return true
  const sinceFull = now - state.lastFullSyncAt
  return sinceFull >= trackerMirrorFullSyncEveryMs || sinceFull < -trackerMirrorPollIntervalMs
}

export type TrackerMirrorDeviceState = {
  remoteCursor?: string
  lastFullSyncAt?: number
  lastRunAt?: number
  lastSuccessAt?: number
  nextRunAt?: number
  failures: number
  lastSummary?: MirrorRunSummary
}

export type TrackerMirrorServiceDeps = {
  loadLinks: () => Promise<MirrorLink[]>
  /** Whether this device can mirror the link: it holds a token for the link's site. Every
   *  member's device with a token mirrors it with that person's own token (no runner device). */
  canRun: (link: MirrorLink) => Promise<boolean>
  loadState: () => Promise<Record<string, TrackerMirrorDeviceState>>
  saveState: (state: Record<string, TrackerMirrorDeviceState>) => Promise<void>
  runLink: (link: MirrorLink, options: { since?: string }) => Promise<MirrorRunSummary>
  onRun?: (link: MirrorLink, summary: MirrorRunSummary) => void
  /** A poll that could not read its links or state (READ-2: nothing runs; the next poll retries). */
  onTickError?: (error: unknown) => void
  /** Claims or renews this window's run lease for the vault; false = another window runs the
   *  mirror (src/services/routineRunLease.ts, purpose `tracker-mirror`). Absent: no lease. */
  acquireRunLease?: () => Promise<boolean>
  now?: () => number
}

export type TrackerMirrorService = {
  start: (tickMs?: number) => void
  stop: () => void
  tick: () => Promise<void>
  /** Runs now with a full listing — every link this device runs, or one. */
  syncNow: (linkId?: string) => Promise<MirrorRunSummary[]>
}

export function createTrackerMirrorService(deps: TrackerMirrorServiceDeps): TrackerMirrorService {
  const now = deps.now ?? (() => nowMs())
  const running = new Map<string, Promise<MirrorRunSummary>>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let started = false
  let minTickMs = trackerMirrorTickMs
  let ticking: Promise<void> | null = null
  // Serializes state writes so concurrent runs of different links never
  // overwrite each other's fields.
  let stateQueue: Promise<unknown> = Promise.resolve()
  const updateState = (linkId: string, update: (current: TrackerMirrorDeviceState) => TrackerMirrorDeviceState) => {
    const next = (async () => {
      await stateQueue
      const state = await deps.loadState()
      state[linkId] = update(state[linkId] ?? { failures: 0 })
      await deps.saveState(state)
    })()
    // best-effort: a failed state save must not block the next, and the caller still gets the error
    stateQueue = next.catch(() => undefined)
    return next
  }

  const runnable = async (links: readonly MirrorLink[]) => {
    const can = await Promise.all(links.map((link) => deps.canRun(link).catch((error: unknown) => { logRuntimeError('sync.tracker_can_run_failed', error); return false })))
    return links.filter((_, index) => can[index])
  }

  const run = (link: MirrorLink, manual: boolean): Promise<MirrorRunSummary> => {
    const inFlight = running.get(link.id)
    if (inFlight) return inFlight
    // Keep the lease while the run is in flight (a long run outlasts the lease's TTL).
    const heartbeat = deps.acquireRunLease ? setInterval(() => { void deps.acquireRunLease?.().catch((error: unknown) => { logRuntimeError('sync.tracker_lease_heartbeat_failed', error); return false }) }, trackerMirrorLeaseHeartbeatMs) : null
    const promise = (async () => {
      const state = (await deps.loadState())[link.id] ?? { failures: 0 }
      const startedAt = now()
      const full = manual || fullSyncDue(state, startedAt)
      const summary = await deps.runLink(link, full ? {} : { since: state.remoteCursor })
      const finishedAt = now()
      await updateState(link.id, (current) => {
        if (summary.error) {
          const failures = current.failures + 1
          const backoff = backoffDelayMs(trackerMirrorFailureBackoff, failures - 1)
          return { ...current, failures, lastRunAt: finishedAt, nextRunAt: finishedAt + Math.max(backoff, summary.retryAfterMs ?? 0), lastSummary: summary }
        }
        return {
          ...current,
          failures: 0,
          lastRunAt: finishedAt,
          lastSuccessAt: finishedAt,
          nextRunAt: finishedAt + trackerMirrorPollIntervalMs,
          ...(summary.remoteCursor ? { remoteCursor: summary.remoteCursor } : {}),
          ...(summary.full ? { lastFullSyncAt: startedAt } : {}),
          lastSummary: summary,
        }
      })
      deps.onRun?.(link, summary)
      return summary
    })()
    running.set(link.id, promise)
    void promise.finally(() => {
      running.delete(link.id)
      if (heartbeat) clearInterval(heartbeat)
    // best-effort: the detached cleanup chain drops a rejection the caller of run already receives
    }).catch(() => undefined)
    return promise
  }

  const schedule = (delayMs: number) => {
    if (timer) clearTimeout(timer)
    timer = started ? setTimeout(() => { timer = null; void tick() }, Math.min(Math.max(delayMs, minTickMs), trackerMirrorPollIntervalMs)) : null
  }

  const tick = () => {
    ticking ??= (async () => {
      // No link runs here: the next check is one poll interval away.
      let nextDelayMs = trackerMirrorPollIntervalMs
      try {
        const links = await runnable((await deps.loadLinks()).filter((link) => link.enabled))
        const state = await deps.loadState()
        const due = links.filter((link) => trackerMirrorPollDue(state[link.id], now()))
        let leaseHeld = true
        for (const link of due) {
          // Claimed (or renewed) before each link: another window holding it runs them instead.
          if (deps.acquireRunLease && !await deps.acquireRunLease().catch((error: unknown) => { logRuntimeError('sync.tracker_lease_acquire_failed', error); return false })) {
            leaseHeld = false
            break
          }
          await run(link, false).catch((error: unknown) => { logRuntimeError('sync.tracker_run_failed', error) })
        }
        // Another window runs the mirror: check again in one poll interval (it may close).
        if (links.length > 0 && leaseHeld) {
          const after = await deps.loadState()
          const current = now()
          nextDelayMs = Math.min(...links.map((link) => (trackerMirrorPollDue(after[link.id], current) ? 0 : (after[link.id]?.nextRunAt ?? current) - current)))
        }
      } catch (error) {
        // An unreadable links or state file: run nothing this poll and try again next time.
        deps.onTickError?.(error)
      } finally {
        ticking = null
        schedule(nextDelayMs)
      }
    })()
    return ticking
  }

  return {
    start(tickMs = trackerMirrorTickMs) {
      if (started) return
      started = true
      minTickMs = tickMs
      void tick()
    },
    stop() {
      started = false
      if (timer) clearTimeout(timer)
      timer = null
    },
    tick,
    async syncNow(linkId) {
      const links = (await deps.loadLinks()).filter((link) => !linkId || link.id === linkId)
      if (linkId && links.length === 0) throw new Error('This tracker link no longer exists.')
      const here = await runnable(links)
      if (linkId && here.length === 0) throw new Error('Enter your access token for this tracker on this device first.')
      if (here.length > 0 && deps.acquireRunLease && !await deps.acquireRunLease().catch((error: unknown) => { logRuntimeError('sync.tracker_lease_acquire_failed', error); return false })) throw new Error(trackerMirrorLeaseHeldMessage)
      return Promise.all(here.map((link) => run(link, true)))
    },
  }
}
