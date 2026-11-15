/**
 * How a window answers a read-model read that cannot answer (READ-5): the shared
 * "unavailable" message and the typed read result. The read itself goes through the
 * read-model client to the device index (READ-6, READ-7).
 */

import { isReadModelUnavailableError } from './client/types'

/**
 * Why the read model can't answer (SE8), typed: `loading` until a first answer arrives,
 * `rebuilding` while the vault has no built index yet (the owner is building it), `failed`
 * when the index could not answer (a corrupt index or a query that threw). Only `failed` gets
 * Retry and Rebuild Index; no state promises a rebuild that isn't happening.
 */
export type ReadModelUnavailableState = 'loading' | 'rebuilding' | 'failed'

/** The copy per state: the one place read-unavailable copy is defined (check-concern-owners `read-unavailable-copy`). */
export const readModelUnavailableCopy: Record<ReadModelUnavailableState, string> = {
  loading: 'Loading…',
  rebuilding: "The vault index is being built, so nothing can be listed here yet. This fills in when it's ready.",
  failed: "The vault index couldn't answer, so nothing can be listed here. Try again, or rebuild the index.",
}

/** Index-down messages for a caller that names what it could not do (READ-5). */
export const indexNotReadyMessage = 'The vault index is not ready yet.'
export const indexNotReadyToCheckParentMessage = 'The vault index is not ready to check that parent.'
export const indexUnavailableStatusMessage = 'SQLite index is unavailable.'
export const mergeNeedsIndexMessage = "Merging needs to find and read every object that references these: the vault index is not ready or a referencing file can't be read. Try again when indexing finishes, or fix the file."
export const personMergeNeedsIndexMessage = 'Unable to merge people: the search index is unavailable, so references to them cannot be found. Try again once the vault finishes indexing.'

/** The message a list, search, picker or lookup shows when the read model can't answer and
 *  the reason is not known (READ-5): empty results never pass as complete. */
export const readModelUnavailableMessage = readModelUnavailableCopy.failed

/** Whether `label` is the failed copy, which comes with Retry and Rebuild Index (SE8). */
export function isReadModelFailedCopy(label: string | undefined): boolean {
  return label === readModelUnavailableCopy.failed
}

/** The state of a read that rejected with `error`: no built index yet is `rebuilding`, anything else `failed`. */
export function readModelFailureState(error: unknown): 'rebuilding' | 'failed' {
  return isReadModelUnavailableError(error) ? 'rebuilding' : 'failed'
}

/** A read-model read that can't answer is typed, never an empty "no results". */
export type ReadModelRead<T> =
  | { status: 'ok'; value: T }
  | { status: 'unavailable'; state: 'rebuilding' | 'failed'; message: string }

function unavailable(state: 'rebuilding' | 'failed'): { status: 'unavailable'; state: 'rebuilding' | 'failed'; message: string } {
  return { status: 'unavailable', state, message: readModelUnavailableCopy[state] }
}

/**
 * A read-model read for render or an effect. `read` returns `undefined` when there
 * is no read model (or no such query): `rebuilding`; a read that threw is typed by its
 * error (SE8). Either way the answer is `unavailable` with its state's copy (READ-5) —
 * callers show it instead of an empty list, and never fall back to scanning loaded records.
 */
export function readModelRead<T>(read: () => T | undefined): ReadModelRead<T> {
  try {
    const value = read()
    return value === undefined ? unavailable('rebuilding') : { status: 'ok', value }
  } catch (error) {
    return unavailable(readModelFailureState(error))
  }
}

/** The value of a read, or `fallback` when it was unavailable (for callers that
 *  report unavailability through their own typed result, e.g. `null` = unknown). */
export function readModelValue<T>(read: ReadModelRead<T>, fallback: T): T {
  return read.status === 'ok' ? read.value : fallback
}
