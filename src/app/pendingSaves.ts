import { asError } from '../domain/errors'
/**
 * Every object save of this window still on its way to the write coordinator (a save first
 * reads through the read-model client — references, labels, ids — and only then dispatches its
 * write). The flushes that must include the latest edit — quit, vault switch, a LAN sync's
 * pre-sync flush — wait for them (`saveAllDirty`, useObjectDraft.ts) before draining the write
 * queue, so a save started just before is never left behind, whichever path started it: the
 * draft controller's autosaves, an explicit Save button, a transcript's suggestion or
 * transcription save (all through `kindActions`, tracked by hook key in `bindAppHooks`).
 *
 * It also owns the debounced saves that are not editor drafts (D#1): the Learn notebook's Run
 * tab, the LAN sync event log, the LAN peer "last seen" store (`createDebouncedSave`). One is
 * written when its debounce ends, when its owner flushes it (a tab that closes), and when a
 * flush that must include the latest edit starts every scheduled one at once
 * (`startScheduledSaves`, called by `saveAllDirty` before it waits). A timer-driven save
 * outside this module is a concern-owner violation (`debounced-save`,
 * scripts/check-concern-owners.mjs). Editor typing has its own owner, `pendingEditorCommits.ts`.
 */

const pending = new Set<Promise<unknown>>()

/** Tracks `work` until it settles (dispatched, or failed); returns it unchanged. */
export function trackPendingSave<T>(work: T): T {
  if (!work || typeof (work as { then?: unknown }).then !== 'function') return work
  const settled = (async () => {
    try {
      await Promise.resolve(work)
    } catch {
      // best-effort: a failed save still settles its tracker and the caller keeps the rejection
    }
  })()
  pending.add(settled)
  void (async () => {
    try {
      await settled
    } catch {
      // best-effort: removing a settled save from the tracker
    }
    return pending.delete(settled)
  })()
  return work
}

/** Resolves once every save tracked so far (and any a settling save started meanwhile) has settled. */
export async function pendingSavesSettled(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending])
}

/** A save that isn't a kind's `save` hook: quit, a vault switch and a sync wait for it too. */
export function trackedSave<A extends unknown[], R>(save: (...args: A) => R): (...args: A) => R {
  return (...args) => trackPendingSave(save(...args))
}

const scheduled = new Set<() => Promise<void>>()

export type DebouncedSave = {
  /** Starts the wait (restarts it, unless `keepFirstDeadline`); `run` writes when it ends. */
  schedule(): void
  /** Writes a scheduled save now; resolves once it (and one already writing) settled. */
  flush(): Promise<void>
  /** Drops a scheduled save without writing it (a test's reset). */
  cancel(): void
}

/**
 * A save `run` that waits `delayMs` after the last `schedule()`. While scheduled or writing it
 * is tracked, so `startScheduledSaves` + `pendingSavesSettled` include it. A failure is `run`'s
 * own to report (the notebook's goes through the save boundary's notice). `keepFirstDeadline`:
 * a schedule while one is pending keeps its deadline, so a stream of changes still writes
 * every `delayMs` (the LAN stores).
 */
export function createDebouncedSave(delayMs: number, run: () => unknown, options: { keepFirstDeadline?: boolean } = {}): DebouncedSave {
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> = Promise.resolve()
  const stop = () => {
    if (timer === undefined) return false
    clearTimeout(timer)
    timer = undefined
    scheduled.delete(flush)
    return true
  }
  async function flush() {
    if (stop()) {
      // `run` starts now, so it reads its owner's state at the moment of the flush.
      let started: unknown
      try { started = run() } catch (error) { started = Promise.reject(asError(error)) }
      writing = (async () => {
        try {
          await Promise.resolve(trackPendingSave(started))
        } catch {
          // best-effort: a failed debounced save is reported by its run and the flush still settles
        }
      })()
    }
    await writing
  }
  return {
    schedule() {
      if (options.keepFirstDeadline && timer !== undefined) return
      stop()
      scheduled.add(flush)
      timer = setTimeout(() => { void flush() }, delayMs)
    },
    flush,
    cancel() { stop() },
  }
}

/** Starts every scheduled debounced save now (each is then tracked until it settles). */
export function startScheduledSaves() {
  for (const flush of [...scheduled]) void flush()
}
