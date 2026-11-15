/** Sync conflict copies and decisions the platform API passes. Split out of platformApi.ts: import these types from here, never through a re-export. */
import type { HistorySideSummary, UnrelatedHistoryCause, UnrelatedHistoryDecision } from '../domain/appNotices'

/** What an in-app inbox entry is (SD2, STORE-12; Swift `ConflictInboxEntryKind`): absent for a
 *  sync field conflict. `object-copy`: `conflictCopyPath` is a copy of the object's file;
 *  `dropped-fields`: a save left out keys and comments the schema doesn't place (SD5, D4). */
export type ConflictInboxEntryKind = 'object-copy' | 'local-save' | 'dropped-fields'

export type SyncConflictEntry = {
  id: string
  objectPath: string
  objectType: string
  device: string
  autoMergedFields: string[]
  pendingFields: string[]
  fieldChanges?: SyncConflictFieldChange[]
  conflictCopyPath?: string
  manualMergePath?: string
  lifecycle: 'temporary' | 'promoted'
  detectedAt: string
  /** SY2: the entry was open when the vault was restored from a backup (kept, never deleted). */
  beforeRestore?: boolean
  entryKind?: ConflictInboxEntryKind
  /** Neither side can be kept until a re-sync records the conflict again (an old or side-less
   *  whole-file copy; Swift `ConflictInboxManager.needsResync`). */
  needsResync?: true
}

/** SY1: one side of a whole-object conflict as git stores it. A binary side has no text
 *  (`localValue`/`remoteValue` are absent) and is shown by size, never decoded. */
export type SyncConflictSide = {
  blobOid: string
  size: number
  binary: boolean
  deleted: boolean
}

export type SyncConflictFieldChange = {
  field: string
  localValue?: string
  remoteValue?: string
  /** The side with no value (Y3): it deleted the object in a whole-object modify/delete
   *  conflict (field "") or removed the field. Never the same as "" (empty). */
  deleted?: 'local' | 'remote'
  localUpdatedAt?: string
  remoteUpdatedAt?: string
  suggestedValue?: string
  suggestedSource?: 'local' | 'remote' | 'manual'
  /** Whole-object conflicts (field ""): each side's blob, size and binary flag. */
  localSide?: SyncConflictSide
  remoteSide?: SyncConflictSide
  /** The field conflicts for more than "both sides changed it": a text value over the merge size cap is never diffed. */
  reason?: 'text-too-large'
}

/** A peer's mass deletion this vault held back (Y2): the files are kept until the user
 *  applies the deletions or keeps them. `files` maps each kept path to its held digest. */
export type HeldSyncDeletion = {
  id: string
  device: string
  files: Record<string, string>
  vaultFileCount: number
  heldAt: string
}

export type HeldSyncDeletionDecision = 'apply' | 'keep'

/** A peer's history of this vault that shares no commit with this device's and may not merge
 *  with it (SY6, `cause`). Sync with that peer pauses until the user keeps one side;
 *  `deviceName`: the peer's name from the trust store. */
export type UnrelatedSyncHistory = {
  id: string
  device: string
  deviceName: string
  localHead: string
  incomingHead: string
  incomingRoots: string[]
  cause: UnrelatedHistoryCause
  askedAt: string
  /** The user kept this device's history: sync with the peer stays paused until it asks again. */
  declined: boolean
  /** `forked` only (FORK-CHOICE): the parked side (`localHead`) and the peer's new one since the commit they share. */
  localSide?: HistorySideSummary
  incomingSide?: HistorySideSummary
}

export type UnrelatedSyncHistoryDecision = UnrelatedHistoryDecision

export type SyncConflictDecision = 'keepLocal' | 'keepRemote' | 'merge' | 'applyManualMerge'

export type SyncConflictEvent = {
  id: string
  decision?: SyncConflictDecision | 'promote' | 'discard'
  objectPath?: string
  /** The vault whose inbox changed (canonical root); absent when the host did not say. */
  root?: string
}
