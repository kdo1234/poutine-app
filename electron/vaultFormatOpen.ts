import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stampedVaultFormatMarkerText, vaultFormatMarkerPath, vaultOpenFormat, type VaultOpenFormat } from '../src/domain/vaultFormat'
import type { VaultQueueJobContext, VaultWriteQueue } from './vaultWriteQueue'
import { errnoCode } from '../src/domain/errors'

/**
 * The desktop's vault-open format gate (IN10, D8): `vault:watch` calls `openVaultFormat` before
 * it mounts anything.
 * - refused (an older vault or object format): the vault does not open (`older-format`).
 * - read-only (an unknown or newer format): the vault mounts, its write queue refuses every
 *   job and the window shows the banner. No repair, snapshot or stamp runs.
 * - writable: writes go ahead, and a vault without a marker gets this build's
 *   (`stampVaultFormatMarker`, inside the vault-open job, after a restore is recovered).
 */
export type VaultFormatOpen = { state: VaultOpenFormat; stamp: boolean }

export async function openVaultFormat(root: string, queue: VaultWriteQueue, appVersion?: string): Promise<VaultFormatOpen> {
  let markerText: string | null
  try {
    markerText = await readFile(join(root, ...vaultFormatMarkerPath.split('/')), 'utf8')
  } catch (error) {
    // A marker that exists but can't be read is not this build's: read-only, never stamped over.
    markerText = errnoCode(error) === 'ENOENT' ? null : ''
  }
  const state = vaultOpenFormat(markerText, appVersion)
  queue.refuseWrites(state.kind === 'writable' ? null : state.message)
  return { state, stamp: state.kind === 'writable' && markerText === null }
}

/** Writes this build's marker into a vault that has none, as a write of the running job. */
export async function stampVaultFormatMarker(context: VaultQueueJobContext): Promise<void> {
  await context.writeText(vaultFormatMarkerPath, stampedVaultFormatMarkerText())
}
