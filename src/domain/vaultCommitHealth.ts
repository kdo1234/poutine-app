import { trimTrailingAny } from './trailingTrim.ts'
import { markdownTextLines } from './markdownLineEndings'
import { backoffDelayMs, mayRetry, type BackoffPolicy } from './backoff'

/**
 * Whether a vault's history is being saved (SD3): the state of its write queue's commits,
 * owned by that queue (electron/vaultWriteQueue.ts) and shown through the notice owner
 * (src/domain/appNotices.ts). A failed commit keeps its paths pending and is retried with a
 * bounded backoff, 2 s doubling to a 60 s cap, `commitRetryMaxAttempts` times; then the state
 * is `failed` until a new write commits or the user retries.
 */
export type VaultCommitHealth =
  | { state: 'ok' }
  | { state: 'retrying'; attempt: number; nextAt: number; reason: string }
  | { state: 'failed'; reason: string }

export const commitRetryFirstDelayMs = 2_000
export const commitRetryMaxDelayMs = 60_000
export const commitRetryMaxAttempts = 8
const commitRetryBackoff: BackoffPolicy = { retries: commitRetryMaxAttempts, baseMs: commitRetryFirstDelayMs, maxMs: commitRetryMaxDelayMs }

/** The wait before retry `attempt` (1-based): 2 s, 4 s, 8 s, … capped at 60 s. */
export function commitRetryDelayMs(attempt: number) {
  return backoffDelayMs(commitRetryBackoff, attempt - 1)
}

/** The health after the `attempt`-th failure in a row (1-based) at `now`. */
export function failedCommitHealth(attempt: number, reason: string, now: number): VaultCommitHealth {
  return !mayRetry(commitRetryBackoff, attempt - 1)
    ? { state: 'failed', reason }
    : { state: 'retrying', attempt, nextAt: now + commitRetryDelayMs(attempt), reason }
}

/** git's "Unable to create '<vault>/.git/<lock>': File exists": another git holds that lock. */
const heldGitLock = /Unable to create '[^']*?(\.git\/[^']+\.lock)': File exists/u

/**
 * A commit failure's reason as one line for a notice (git prints `fatal: …` lines). A git lock
 * another git program holds (the sweep keeps it, SD4) reads as that, so the retry says why.
 */
export function commitFailureReason(error: unknown) {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const held = heldGitLock.exec(text)?.[1]
  if (held) return `another git program is using this vault (${held})`
  const line = markdownTextLines(text).map((part) => part.trim()).find(Boolean) ?? ''
  return trimTrailingAny(line.replace(/^(fatal|error):\s*/iu, ''), '.') || 'the commit failed'
}

/** A native queue's health as the iOS plugin answers it (PoutineGit `CommitHealth`: optional fields by state). */
export function vaultCommitHealthFromNative(wire: { state: 'ok' | 'retrying' | 'failed'; attempt?: number; nextAt?: number; reason?: string }): VaultCommitHealth {
  const reason = wire.reason || 'the commit failed'
  if (wire.state === 'retrying') return { state: 'retrying', attempt: wire.attempt ?? 1, nextAt: wire.nextAt ?? 0, reason }
  if (wire.state === 'failed') return { state: 'failed', reason }
  return { state: 'ok' }
}
