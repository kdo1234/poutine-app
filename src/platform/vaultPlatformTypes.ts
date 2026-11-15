/** Vault events, picked attachments, device index answers and People directory token requests the platform API passes. Split out of platformApi.ts: import these types from here, never through a re-export. */

export type VaultReplacedEvent = {
  root: string
  reason: 'backup-restore'
  backupPath?: string
}

/** iOS: the process's one primary vault changed in another window; this window follows it.
 *  `previousRoot` stays writable for this window until its switch unmounts it. */
export type PrimaryVaultChangedEvent = {
  root: string
  previousRoot: string
}

export type PickedAttachmentFile = {
  path: string
  fileName: string
  byteSize?: number
  /** The file already sits inside the vault (a staging copy): move it into place. */
  stagedInVault?: boolean
}

/** The device index owner's answer for a vault a window waits on (desktop, iOS). */
/** A vault file the device index could not read (vault-relative path): its rows stay as they were. */
type DeviceIndexReadError = { path: string; message: string }

export type DeviceIndexVaultReady =
  | { ok: true; vaultId: string; readErrors?: DeviceIndexReadError[] }
  | { ok: false; code: 'vault-root-conflict'; vaultId: string; existingRoot: string }
  | { ok: false; code: 'not-a-vault' | 'failed'; message: string }

/** The device index after the writes reported so far: the vault's index version and how many objects the last batch changed. */
export type DeviceIndexIndexed = { vaultId: string; indexVersion: number; changed: number }

/** Saving a People directory token. Electron main binds it to the origin the
 *  vault's own config names (and ignores `origin`); iOS binds it to `origin`,
 *  which the caller derives from the same config. */
export type PeopleDirectoryTokenRequest = { vaultKey: string; vaultRoot: string; origin: string; token: string }
