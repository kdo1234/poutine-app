import { isMissingFileError } from '../domain/errorText/errorCore'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import type { VaultChangeEvent } from '../domain/types'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * A vault file read that keeps "absent" apart from "unreadable" (READ-2):
 *
 * - `present`: the file's text;
 * - `absent`: the platform reported that no such file exists — the only answer
 *   that may lead to creating it (create-if-absent) or to using defaults;
 * - `unreadable`: anything else (permission, I/O, a missing vault API): the
 *   answer is unknown, so nothing may be created over, overwritten or reset.
 */
export type VaultFileRead =
  | { status: 'present'; text: string }
  | { status: 'absent' }
  | { status: 'unreadable'; message: string }

export function vaultReadErrorMessage(error: unknown, fallback = 'Unable to read vault file.') {
  return error instanceof Error && error.message ? error.message : typeof error === 'string' && error ? error : fallback
}

export async function readVaultFile(path: string): Promise<VaultFileRead> {
  const api = platformApi()
  if (!api?.readFile) return { status: 'unreadable', message: 'Vault API is unavailable.' }
  try {
    if (api.readFileIfPresent) {
      const text = await api.readFileIfPresent(path)
      return text === null ? { status: 'absent' } : { status: 'present', text }
    }
    return { status: 'present', text: await api.readFile(path) }
  } catch (error) {
    return isMissingFileError(error) ? { status: 'absent' } : { status: 'unreadable', message: vaultReadErrorMessage(error) }
  }
}

/** The error for a vault file that exists (or may exist) but could not be read: its
 *  caller must not write, reset or create anything in its place (READ-2). */
export function unreadableFileError(path: string, message: string): Error {
  return new Error(`${path} could not be read (${message}); it was left unchanged.`)
}

/** The file's text, or null when it is absent. Throws VaultFileUnreadableError
 *  when it exists but can't be read. A platform without `readFile` (tests, a
 *  write-only shim) has nothing to compare against and reads as absent. */
export async function readVaultTextIfPresent(path: string): Promise<string | null> {
  if (!corePlatformApi()?.readFile) return null
  const read = await readVaultFile(path)
  if (read.status === 'present') return read.text
  if (read.status === 'absent') return null
  throw unreadableFileError(path, read.message)
}

function fileIsInVault(filePath: string, root: string) {
  return filePath.startsWith(`${trimTrailingSlashes(root)}/`)
}

/** Whether a vault-change notification may concern `filePath` (absolute): a change of that file,
 *  or a notification that names no file (a whole-vault refresh), which may concern any file. */
export function vaultChangeTouchesFile(filePath: string, changedRoot: string, change?: VaultChangeEvent | VaultChangeEvent[]) {
  const changes = Array.isArray(change) ? change : change ? [change] : []
  if (changes.length === 0) return fileIsInVault(filePath, changedRoot)
  return changes.some((item) => item.relativePath.replace(/^\/+/u, '') !== '' && joinVaultPath(item.root, item.relativePath) === filePath)
}

/** Calls `onChange` when the vault watcher reports that `filePath` (absolute) changed on disk,
 *  or that its vault was replaced; returns the unsubscribe. A platform without a watcher never calls it. */
export function subscribeVaultFileChanged(filePath: string, onChange: () => void): () => void {
  const api = platformApi()
  const unsubscribers: Array<() => void> = []
  if (api?.onVaultChanged) unsubscribers.push(api.onVaultChanged((changedRoot, change) => {
    if (vaultChangeTouchesFile(filePath, changedRoot, change)) onChange()
  }))
  if (api?.onVaultReplaced) unsubscribers.push(api.onVaultReplaced((event) => {
    if (fileIsInVault(filePath, event.root)) onChange()
  }))
  return () => { for (const unsubscribe of unsubscribers) unsubscribe() }
}
