import { trimTrailingAny } from './trailingTrim.ts'

/**
 * The keys of the notices a vault's state raises. Main (which sends the notice events) and the
 * renderer (which keys the notices it builds) both spell them here, so one problem is one key.
 */

/** The key of the one notice for a vault whose history is not being saved (SD3). */
export function vaultCommitNoticeKey(root: string) {
  return `vault-commits:${root}`
}

/** The key of the one notice that a restore a kill had interrupted was finished when the vault opened (S18f). */
export function restoreRecoveredNoticeKey(root: string) {
  return `restore-recovered:${root}`
}

/** The prefix every read-error notice key of the vault at `root` starts with. */
export function vaultReadErrorNoticePrefix(root: string) {
  return `vault-read:${trimTrailingAny(root, '/') || root}:`
}

/** The key of the notice for the vault file at vault-relative `path` that could not be read. */
export function vaultReadErrorNoticeKey(root: string, path: string) {
  return `${vaultReadErrorNoticePrefix(root)}${path}`
}
