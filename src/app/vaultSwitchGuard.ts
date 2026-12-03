/**
 * The vault switch's guard against discarding edits (STORE-4). A switch closes the previous
 * vault's object panels and discards their drafts once they are flushed, so it must refuse when
 * the flush could not write them: a panel whose draft is invalid (reference text that was never
 * picked, KIND-3) is skipped by every flush, and a save whose write failed keeps its draft only
 * until the discard.
 */

/** What a flush that must not lose an edit found. */
export type UnsavedDataFlush = {
  /** Panels left unsaved because their drafts can't be saved yet (nothing was flushed). */
  unsavablePanelIds: string[]
  /** Writes that failed while the flush ran (their drafts were not written). */
  failedWrites: number
}

export type FlushUnsavedDataOptions = {
  /** Refuse (save nothing, stop nothing) when a panel's draft can't be saved. */
  refuseUnsavable?: boolean
  /** Save everything that can be saved, then report the panels whose draft cannot be (a quit asks about them). */
  reportUnsavable?: boolean
  /** An explicit Save (Cmd+S): each panel whose draft cannot be saved shows its field errors, with no dialog. */
  showFieldErrors?: boolean
}

export class VaultSwitchRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VaultSwitchRefusedError'
  }
}

/** The refusal message for a flush that could not write every edit, or null when it did. */
export function vaultSwitchRefusal(flush: UnsavedDataFlush | void | undefined): string | null {
  if (!flush) return null
  const unsavable = flush.unsavablePanelIds.length
  if (unsavable > 0) {
    const panels = unsavable === 1 ? 'An open panel has changes' : `${unsavable} open panels have changes`
    return `${panels} that can't be saved yet (a field may hold text that was never picked). Finish or close ${unsavable === 1 ? 'it' : 'them'}, then switch vaults.`
  }
  if (flush.failedWrites > 0) return 'A save failed, so the vault was not switched (your changes are still open). Try again once the save works.'
  return null
}

/**
 * Why a flush did not write every edit, for a refusal message ("{reason}"): an unsavable
 * panel, a failed write, a thrown error, or no report at all.
 */
export function unsavedFlushFailureReason(flush: unknown): string {
  if (flush instanceof Error) return flush.message || 'The save failed.'
  const report = flush as Partial<UnsavedDataFlush> | null | undefined
  const unsavable = report?.unsavablePanelIds?.length ?? 0
  if (unsavable > 0) return `${unsavable === 1 ? 'An open panel has changes' : `${unsavable} open panels have changes`} that can't be saved yet.`
  if ((report?.failedWrites ?? 0) > 0) return 'A save failed.'
  return 'The save did not report back.'
}
