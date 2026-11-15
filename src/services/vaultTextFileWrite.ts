import { contentRevision } from '../domain/contentRevision'
import { platformApi } from '../platform/platformApi'
import { trackVaultActivity } from './vaultActivity'
import { readVaultTextIfPresent } from './vaultFileRead'
import {
  attributionArgs,
  checkVaultWritePrecondition,
  type VaultConditionalWriteResult,
  type VaultQueuedTextWriteCondition,
  type VaultQueuedTextWriteResult,
  type VaultWriteAttribution,
  type VaultWriteExpectedRevision,
} from './vaultWritePrecondition'

const maxWriteAttempts = 3

/**
 * The renderer's one path for a vault text file (STORE-9): on desktop, one job of the
 * vault's write queue in Electron main (`queueVaultTextWrite`, electron/vaultWriteQueue.ts),
 * which checks the condition against the file when the job runs, writes, tells every
 * window and commits it; the renderer never commits. Settings, config, chat,
 * conflict-inbox, tracker-mirror, eval and object files all write through here. A platform
 * without the queue uses its atomic `writeFileIfUnchanged`, else a re-check right before
 * a plain write.
 */
export async function queueVaultTextWrite(
  path: string, content: string, condition: VaultQueuedTextWriteCondition = {}, attribution: VaultWriteAttribution = {},
): Promise<VaultQueuedTextWriteResult> {
  return trackVaultActivity(async () => {
    const api = platformApi()
    if (api?.queueVaultTextWrite) return api.queueVaultTextWrite(path, content, condition, ...attributionArgs(attribution))
    const expected: VaultWriteExpectedRevision | undefined = condition.createOnly ? null : condition.expectedRevision
    if (expected !== undefined) {
      if (api?.writeFileIfUnchanged) return api.writeFileIfUnchanged(path, content, expected)
      if (!api?.writeFile) throw new Error('Vault API is unavailable.')
      const check = checkVaultWritePrecondition(await readVaultTextIfPresent(path), expected)
      if (!check.ok) return check
    }
    if (!api?.writeFile) throw new Error('Vault API is unavailable.')
    await api.writeFile(path, content)
    return { ok: true }
  })
}

/** Conditional write (compare-before-write, or create-if-absent for null) through `queueVaultTextWrite`. */
export function writeVaultTextIfUnchanged(
  path: string, content: string, expected: VaultWriteExpectedRevision, attribution: VaultWriteAttribution = {},
): Promise<VaultConditionalWriteResult> {
  return queueVaultTextWrite(path, content, expected === null ? { createOnly: true } : { expectedRevision: expected }, attribution)
}

export type VaultTextFileUpdate = {
  /** The text to write for the file as it is now (null = absent), or null to leave it unchanged. */
  next: (current: string | null) => string | null
  /** Create-if-absent: never replace a file that exists. */
  createOnly?: boolean
}

/**
 * Compare-before-write for a whole text file that is not a workspace object
 * (settings, configs). Reads the file, derives the new text from what is on
 * disk now, and writes only if the file still holds what was read; a change
 * landing in between makes it start over. An unreadable file throws and is
 * never written (READ-2). Returns the text on disk afterwards.
 */
export async function updateVaultTextFile(path: string, update: VaultTextFileUpdate): Promise<{ written: boolean; content: string | null }> {
  for (let attempt = 1; ; attempt += 1) {
    const current = await readVaultTextIfPresent(path)
    if (update.createOnly && current !== null) return { written: false, content: current }
    const content = update.next(current)
    if (content === null || content === current) return { written: false, content: current }
    const result = await writeVaultTextIfUnchanged(path, content, current === null ? null : contentRevision(current))
    if (result.ok) return { written: true, content }
    if (attempt >= maxWriteAttempts) throw new Error(`${path} kept changing on disk while saving; the file was not overwritten.`)
  }
}
