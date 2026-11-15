import { formatByteSize } from './onDeviceModels'
import { slashPath } from './vaultPathIdentity'

// History restore never writes an empty or missing version over an object (FR83): an empty
// file no longer parses, and the version it replaced is only in git. The desktop restore IPC,
// the iOS bridge and the History panel all refuse with this reason.

/** Why a History IPC failure is closed (R14): the panel maps the code, it does not show free text. */
export type ObjectGitFailureReason =
  | 'no-repository'
  | 'status-failed'
  | 'outside-vault'
  | 'invalid-revision'
  | 'history-failed'
  | 'not-in-history'
  | 'deleted-revision'
  | 'path-not-in-revision'
  | 'version-unreadable'
  | 'version-missing'
  | 'version-empty'
  | 'unsaved-changes'

/** Why `content` must not be restored over the current object (null when it may be). */
export function historyRestoreRefusal(content: string | null | undefined): 'version-missing' | 'version-empty' | null {
  if (content === null || content === undefined) return 'version-missing'
  return content.trim() ? null : 'version-empty'
}

/** The sentence a History panel shows for a closed git failure. */
export function objectGitFailureMessage(failure: { reason: ObjectGitFailureReason; revision?: string; path?: string }): string {
  const revision = (failure.revision ?? '').slice(0, 8)
  const path = failure.path ?? 'The file'
  switch (failure.reason) {
    case 'no-repository': return 'This vault does not have git history yet.'
    case 'status-failed': return 'Unable to check git status.'
    case 'outside-vault': return 'Object path is outside this vault.'
    case 'invalid-revision': return 'Invalid git revision.'
    case 'history-failed': return 'Unable to read git history.'
    case 'not-in-history': return `Revision ${revision} is not in this file's history.`
    case 'deleted-revision': return historyDeletedRevisionReason
    case 'path-not-in-revision': return `${path} is not in revision ${revision}.`
    case 'version-unreadable': return 'Unable to read that version.'
    case 'version-missing': return 'That version could not be read, so there is nothing to restore.'
    case 'version-empty': return 'That version is empty; restoring it would erase the current object.'
    case 'unsaved-changes': return historyRestorePathUnsavedReason
  }
}

/** Why a restore waits: the restored file itself has changes History does not hold yet (FR84, FR92). */
export const historyRestorePathUnsavedReason = "This file has changes that aren't in History yet. Restore after save saves them first, so they stay in History."

/**
 * The dirty vault paths that block restoring `relativePath` (vault-relative, `/`-separated): only
 * the restored file itself (FR84). Another file's pending change neither blocks the restore nor
 * is touched by it.
 */
export function restoreBlockingPaths(dirtyPaths: readonly string[], relativePath: string): string[] {
  return dirtyPaths.filter((path) => slashPath(path) === relativePath)
}

/** The History label and refusal of a commit that deleted the file. */
export const historyDeletedRevisionReason = 'This commit deleted the file; it has no version to show or restore.'

/**
 * What History shows for a version that is a binary file: its size, never its bytes as text.
 * Restore puts back those exact bytes (the desktop IPC and the iOS bridge write them as is).
 */
export function historyBinaryVersionSummary(byteCount: number): string {
  return `Binary file, ${formatByteSize(byteCount)} (${byteCount} bytes). History shows no lines of a binary file; Restore From puts back these exact bytes.`
}

/**
 * A version's text, or null when its bytes are a binary file: a NUL in the first 8000 bytes
 * (git's own test) or bytes that are not UTF-8, the rule of Swift's `ConflictSide.reading`.
 */
export function historyVersionText(bytes: Uint8Array): string | null {
  if (bytes.subarray(0, 8000).includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    // best-effort: history bytes that are not UTF-8 are not restored as text
    return null
  }
}
