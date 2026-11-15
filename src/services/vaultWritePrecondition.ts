import { contentRevision } from '../domain/contentRevision'

/**
 * Expected state of a file for a conditional write:
 * - a content revision (`contentRevision(text)`): the file must still hold that text;
 * - `null`: create-if-absent — the file must not exist yet.
 */
export type VaultWriteExpectedRevision = string | null

export type VaultConditionalWriteResult =
  | { ok: true }
  | { ok: false; reason: 'changed' | 'exists'; currentRevision: string | null }

/** The compare-before-write of a queued text write: the revision the file must still
 *  have, or create-if-absent; neither is an unconditional write. */
export type VaultQueuedTextWriteCondition = { expectedRevision?: string; createOnly?: boolean }

/**
 * Which sandboxed agent run made a vault write: set only by that run's bridge (its own saves,
 * deletes and assets), never by a user edit. Main takes a write-queue job tagged with a run's id,
 * from that run's window, as the agent's own write (FR87, electron/agentRunRecorder.ts).
 */
export type VaultWriteAttribution = { agentRunId?: string }

/** The trailing platform-call argument for `attribution`: none for a write no agent run made. */
export function attributionArgs(attribution: VaultWriteAttribution): [] | [VaultWriteAttribution] {
  return attribution.agentRunId ? [{ agentRunId: attribution.agentRunId }] : []
}

/** A queued text write's result: the revision it wrote, or why its condition failed. */
export type VaultQueuedTextWriteResult =
  | { ok: true; revision?: string }
  | { ok: false; reason: 'changed' | 'exists'; currentRevision: string | null }

/** Pure precondition check shared by every platform's conditional write
 *  (Electron main, Capacitor, test vaults). `current` is the file's text right
 *  before the write, or null when it does not exist. */
export function checkVaultWritePrecondition(current: string | null, expected: VaultWriteExpectedRevision): VaultConditionalWriteResult {
  if (expected === null) {
    return current === null ? { ok: true } : { ok: false, reason: 'exists', currentRevision: contentRevision(current) }
  }
  if (current === null) return { ok: false, reason: 'changed', currentRevision: null }
  const currentRevision = contentRevision(current)
  return currentRevision === expected ? { ok: true } : { ok: false, reason: 'changed', currentRevision }
}
