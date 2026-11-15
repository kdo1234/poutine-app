import { userFacingError } from './errorText/errorCore'
import { vaultOpenRefusedMessage } from './vaultFormat'
import { trimTrailingAny } from './trailingTrim.ts'

/**
 * What opening a vault folder (`PlatformApi.watchVault`: main's `vault:watch`, iOS's
 * `PoutineVault.mountVault`) answers, as typed reason codes (SE3). Each code has its own copy
 * and action; no failure reads as another one.
 * - `locked-by-instance`: another live instance owns the vault; this window still reads and
 *   writes it (desktop only).
 * - `missing`: the folder is not there (moved, renamed, deleted, or a disk not mounted); the
 *   vault is not opened and nothing re-creates it (SE2).
 * - `permission`: the folder is there but Poutine may not read or write it.
 * - `bookmark-stale`: the access Poutine was given to the folder no longer resolves (iOS).
 * - `older-format`: the vault was made by an older Poutine (IN10); it is never read or converted.
 * - `io`: anything else went wrong opening it.
 * A vault of a newer or unknown format opens `readOnly`, with the banner text (IN10).
 */
const vaultMountFailureReasons = ['locked-by-instance', 'missing', 'permission', 'bookmark-stale', 'older-format', 'io'] as const
export type VaultMountFailureReason = (typeof vaultMountFailureReasons)[number]
/** A reason the vault is not opened at all (every code but `locked-by-instance`). */
export type VaultUnavailableReason = Exclude<VaultMountFailureReason, 'locked-by-instance'>

/** What a restore left in its leftovers folder (an absolute folder): the Mac's and iOS's `RestoreLeftovers`. */
export type RestoreLeftovers = { folder: string; count: number }

/** `restoreLeftovers`: opening the vault settled a restore a kill interrupted, which left these files aside. */
export type VaultWatchResult = { ok: true; readOnly?: string; restoreLeftovers?: RestoreLeftovers } | { ok: false; reason: VaultMountFailureReason; ownerPid?: number }

/** A platform's failure code as a reason; anything it does not name is `io`. */
export function vaultMountFailureReason(code: unknown): VaultMountFailureReason {
  return vaultMountFailureReasons.find((reason) => reason === code) ?? 'io'
}

/** Why the vault is not opened, or null when it opens (also when another instance owns it). */
export function vaultUnavailableReason(watch: VaultWatchResult | null | undefined): VaultUnavailableReason | null {
  if (!watch || watch.ok || watch.reason === 'locked-by-instance') return null
  return watch.reason
}

/** The window's copy for a vault that is not opened, per reason, with the screen's first action. */
export const vaultUnavailableCopy: Record<VaultUnavailableReason, { title: string; body: string; action: 'locate' | 'regrant' | 'retry' }> = {
  missing: {
    title: 'Vault folder not found',
    body: "Poutine can't find this vault's folder. It may have been moved, renamed or deleted, or it is on a disk that isn't connected. Poutine won't create an empty vault in its place.",
    action: 'locate',
  },
  permission: {
    title: "Poutine can't open this vault folder",
    body: "Poutine doesn't have permission to read and write this folder. Choose the folder again to give Poutine access.",
    action: 'regrant',
  },
  'bookmark-stale': {
    title: 'Access to this vault folder has expired',
    body: 'The access you gave Poutine to this folder no longer works, for example because the folder was moved. Choose the folder again to give Poutine access.',
    action: 'regrant',
  },
  'older-format': {
    title: 'Made by an older Poutine',
    body: vaultOpenRefusedMessage,
    action: 'locate',
  },
  io: {
    title: "Couldn't open the vault folder",
    body: "Poutine couldn't read this vault's folder. Check that its disk is connected and working, then try again.",
    action: 'retry',
  },
}

/** One line for a vault named `name` that could not be opened (a mounted vault's notice). */
export function vaultUnavailableMessage(reason: VaultUnavailableReason, name: string): string {
  return `${name}: ${vaultUnavailableCopy[reason].title}. ${vaultUnavailableCopy[reason].body}`
}

/** The vault at `path` could not be opened for `reason`. Thrown by a mount. */
export class VaultUnavailableError extends Error {
  readonly path: string
  readonly reason: VaultUnavailableReason

  constructor(path: string, reason: VaultUnavailableReason) {
    super(`${vaultUnavailableCopy[reason].title}.`)
    this.name = 'VaultUnavailableError'
    this.path = path
    this.reason = reason
  }
}

/** The notice for a vault named `name` a mount refused: its typed reason's copy, else "Couldn't open {name}. {cause}". */
export function vaultMountFailureNotice(error: unknown, name: string): string {
  return error instanceof VaultUnavailableError ? vaultUnavailableMessage(error.reason, name) : userFacingError(error, { action: `open ${name}` })
}

/** The vault-warning copy for a vault another instance owns, or null for any other answer. */
export function vaultOpenElsewhereMessage(watch: VaultWatchResult | null | undefined): string | null {
  if (!watch || watch.ok || watch.reason !== 'locked-by-instance') return null
  const ownerPid = watch.ownerPid ? ` (pid ${watch.ownerPid})` : ''
  return `This vault is already open in another Poutine instance${ownerPid}. Changes here won't be auto-committed or synced until you close the other one.`
}

/** The files an interrupted restore that opening the vault settled left in its leftovers folder, or null. */
export function vaultRestoreLeftovers(watch: VaultWatchResult | null | undefined): RestoreLeftovers | null {
  return watch?.ok && watch.restoreLeftovers && watch.restoreLeftovers.count > 0 ? watch.restoreLeftovers : null
}

/** The leftovers folder as a path inside `root` (what revealing a vault file takes), or null when it is not inside it. */
export function restoreLeftoversVaultPath(root: string, folder: string): string | null {
  const prefix = `${trimTrailingAny(root, '\\/')}/`
  return folder.startsWith(prefix) && folder.length > prefix.length ? folder.slice(prefix.length) : null
}

/** The read-only banner for a vault saved by another Poutine version, or null. */
export function vaultReadOnlyMessage(watch: VaultWatchResult | null | undefined): string | null {
  return watch?.ok && watch.readOnly ? watch.readOnly : null
}
