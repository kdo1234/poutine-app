import { scalarText } from './scalarText.ts'

/**
 * Cancellation: an `AbortError` (a DOMException or an Error of that name, or Node's
 * `ABORT_ERR` code), or any error once `signal` has aborted.
 */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return (error instanceof DOMException || error instanceof Error)
    && (error.name === 'AbortError' || (error as { code?: unknown }).code === 'ABORT_ERR')
}

/** A Node system error's `code` (`ENOENT`, `EEXIST`, ...), or undefined for anything else. */
export function errnoCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

/** Cancellation, not a failure of the work. `isAbortError` matches the name. */
export function abortError(message = 'The operation was aborted.'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * One signal that aborts when any input aborts. `AbortSignal.any` follows them, so a long-lived
 * signal does not keep a hand-added listener.
 */
export function linkSignals(...signals: AbortSignal[]): AbortSignal {
  return AbortSignal.any(signals)
}

/**
 * `signal` or `ms`, whichever ends first. No caller signal means only the time limit
 * (`AbortSignal.timeout`; it is not cleared early).
 */
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return signal ? linkSignals(signal, timeout) : timeout
}

/**
 * Runs `onAbort` when `signal` aborts. `stop` removes the listener so the signal does not keep it
 * after the work settles. An already-aborted signal runs `onAbort` now and adds nothing.
 */
export function followAbort(signal: AbortSignal, onAbort: () => void): { stop: () => void } {
  if (signal.aborted) {
    onAbort()
    return { stop() { /* already aborted; no listener was added */ } }
  }
  const listener = () => onAbort()
  signal.addEventListener('abort', listener, { once: true })
  return { stop() { signal.removeEventListener('abort', listener) } }
}

/** An Error's message, or the thrown value as a string. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** An Error's non-empty message, else `fallback`. */
export function errorMessageOr(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * The thrown or rejected value as an Error (CH13: only an Error is thrown or rejected): an Error as
 * it is, any other value wrapped with it as the `cause`, its text as the message when it is a scalar.
 */
export function asError(value: unknown): Error {
  if (value instanceof Error) return value
  return new Error(scalarText(value) || 'An unknown failure.', { cause: value })
}
