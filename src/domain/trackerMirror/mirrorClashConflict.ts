/**
 * Same-field mirror clashes in the EXISTING sync conflict inbox
 * (`.poutine/sync/conflict-inbox.json`, owned by PoutineSyncCore's
 * ConflictInboxManager; see src/services/localSaveConflictInbox.ts for the
 * other in-app producer). One entry per clashed field, with a field-level
 * ConflictRecord copy: "local" = the Poutine value (keep local = leave the
 * task as it is), "remote" = the tracker value (keep remote = the inbox
 * writes it into the task's TOML field). The engine sees the entry gone on
 * its next run and reconciles from the task's value then.
 *
 * Values are TOML literals: quoted strings, `true`/`false`, `[...]` arrays of
 * ids, bare dates; a missing value means "no value" (keep remote removes the
 * field). The inbox writes the kept one through the merge engine
 * (`writeVaultObjectField`), which keeps its TOML type (SYNC-2, STORE-4), and
 * refuses it when the task's field no longer holds the recorded local value.
 */
type MirrorConflictInboxEntry = {
  id: string
  objectPath: string
  objectType: 'task'
  device: string
  autoMergedFields: string[]
  pendingFields: string[]
  conflictCopyPath: string
  lifecycle: 'temporary'
  detectedAt: string
}

type MirrorConflictRecord = {
  id: string
  path: string
  objectType: 'task'
  field: string
  baseValue?: string
  localValue?: string
  remoteValue?: string
}

export type MirrorClashConflict = {
  id: string
  copyPath: string
  entry: MirrorConflictInboxEntry
  record: MirrorConflictRecord
}
