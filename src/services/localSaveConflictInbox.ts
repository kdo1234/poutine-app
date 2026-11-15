import syncSidecars from '../../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }
import { objectRelativePath } from '../domain/objectStorage'
import type { ObjectKind } from '../domain/types'
import type { ConflictInboxEntryKind, SyncConflictSide } from '../platform/syncConflictTypes'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { readVaultTextIfPresent } from './vaultFileRead'
import { queueVaultTextWrite, updateVaultTextFile } from './vaultTextFileWrite'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { parseConflictInbox } from '../domain/conflictInboxFile'
import { bytesToHex } from '../domain/bytesToHex'
import { nowDate } from '../domain/dateKeys'

/**
 * Records an in-app save that could not be merged with an external change in the
 * EXISTING sync conflict inbox (`.poutine/sync/conflict-inbox.json`, owned by
 * PoutineSyncCore's ConflictInboxManager) — no new conflict UI.
 *
 * The entry is a whole-object conflict (ConflictRecord with no `field`): "local"
 * is the file as it is on disk (kept), "remote" is the in-app version that was
 * NOT written. Keep local = keep the disk version; keep remote = apply the in-app
 * version. The shapes mirror ConflictInboxEntry / ConflictRecord in
 * swift/PoutineSyncCore (dates are ISO-8601 with milliseconds, STORE-10; the Swift
 * side reads both forms through `UtcTimestamp`).
 *
 * The inbox is shared with the Mac helper and iOS (ConflictInboxManager), so it
 * is never rewritten from an unknown state: a missing file is an empty inbox, but
 * a file that can't be read or parsed aborts the write, and every rewrite is
 * compare-before-write against the text that was read (STORE-4, READ-2).
 */
export const conflictInboxRelativePath = syncSidecars.conflictInbox
const localSaveConflictDevice = 'This device (unsaved in-app edit)'
/** The `device` of a dropped-fields entry: a save left out what the schema doesn't declare (SD5, D4). */
export const droppedFieldsConflictDevice = 'Fields Poutine doesn\'t use were removed'
export const vaultSaveConflictEvent = 'poutine:vault-save-conflict'

export type LocalSaveConflictInput = {
  kind: ObjectKind
  objectId: string
  relativePath: string
  diskContent: string
  localContent: string
  baseContent?: string
}

export type VaultSaveConflictEventDetail = {
  root: string
  kind: ObjectKind
  objectId: string
  relativePath: string
}

export function localSaveConflictId(relativePath: string) {
  return `local-save:${relativePath}`
}

export function localSaveConflictCopyPath(relativePath: string) {
  return `.poutine/sync/conflicts/local-save_${relativePath.replace(/[/:]/gu, '_')}.json`
}

/**
 * A local-save conflict's copy (`record`, at `conflictCopyPath`) and its inbox entry, as
 * recordLocalSaveConflict writes them (the Electron e2e seeds one through it too).
 */
export async function localSaveConflictFiles(input: LocalSaveConflictInput, detectedAt = nowDate()) {
  return wholeObjectConflictFiles({
    id: localSaveConflictId(input.relativePath),
    conflictCopyPath: localSaveConflictCopyPath(input.relativePath),
    device: localSaveConflictDevice,
    entryKind: 'local-save',
    kind: input.kind,
    relativePath: input.relativePath,
    localValue: input.diskContent,
    remoteValue: input.localContent,
    baseValue: input.baseContent,
  }, detectedAt)
}

type WholeObjectConflict = {
  id: string
  conflictCopyPath: string
  device: string
  entryKind: ConflictInboxEntryKind
  kind: ObjectKind
  relativePath: string
  localValue: string
  remoteValue: string
  baseValue?: string
}

/** A whole-object conflict's copy and its inbox entry: keep local keeps the file, keep remote writes `remoteValue`. */
async function wholeObjectConflictFiles(input: WholeObjectConflict, detectedAt: Date) {
  const { id, conflictCopyPath } = input
  // SY1: a whole-object record carries each side's git blob (ConflictRecord.wholeFile): the
  // inbox keeps a side only while the file is still that blob.
  const record = {
    id,
    path: input.relativePath,
    objectType: input.kind,
    baseValue: input.baseValue,
    localValue: input.localValue,
    remoteValue: input.remoteValue,
    ...(input.baseValue === undefined ? {} : { baseSide: await textConflictSide(input.baseValue) }),
    localSide: await textConflictSide(input.localValue),
    remoteSide: await textConflictSide(input.remoteValue),
  }
  const entry = {
    id,
    objectPath: input.relativePath,
    objectType: input.kind,
    device: input.device,
    autoMergedFields: [],
    pendingFields: [],
    conflictCopyPath,
    lifecycle: 'temporary',
    detectedAt: detectedAt.toISOString(),
    entryKind: input.entryKind,
  }
  return { conflictCopyPath, record, entry }
}

/** Writes a whole-object conflict's copy and puts its entry in the inbox, replacing one with its id. */
async function recordWholeObjectConflict(root: string, files: Awaited<ReturnType<typeof wholeObjectConflictFiles>>) {
  const { conflictCopyPath, record, entry } = files
  await queueVaultTextWrite(joinVaultPath(root, conflictCopyPath), `${JSON.stringify(record, null, 2)}\n`)
  await updateVaultTextFile(joinVaultPath(root, conflictInboxRelativePath), {
    next: (current) => {
      const entries = parseConflictInbox(current)
      return `${JSON.stringify([...entries.filter((existing) => existing.id !== entry.id), entry], null, 2)}\n`
    },
  })
  return entry
}

function droppedFieldsConflictId(relativePath: string) {
  return `dropped-fields:${relativePath}`
}

export function droppedFieldsConflictCopyPath(relativePath: string) {
  return `.poutine/sync/conflicts/dropped-fields_${relativePath.replace(/[/:]/gu, '_')}.json`
}

/** A save that left out what the file held beyond the schema (SD5, D4): `writtenContent` is the
 *  file as written, `keptContent` the same object written keeping what was left out. */
export type DroppedFieldsInput = {
  kind: ObjectKind
  objectId: string
  relativePath: string
  writtenContent: string
  keptContent: string
}

/**
 * Records what a save left out in the inbox, typed `entryKind: 'dropped-fields'`, so nothing is
 * dropped silently (SD5, D4, STORE-4): a whole-object entry whose local side is the file as
 * written and whose remote side keeps the left-out parts. Discard (keep local) keeps the file,
 * Restore (keep remote) writes them back, each only while the file is still the side's blob.
 * A later save of the file records it again with fresh sides.
 */
export async function recordDroppedFieldsConflict(root: string, input: DroppedFieldsInput) {
  if (!corePlatformApi()?.writeFile) return null
  return recordWholeObjectConflict(root, await wholeObjectConflictFiles({
    id: droppedFieldsConflictId(input.relativePath),
    conflictCopyPath: droppedFieldsConflictCopyPath(input.relativePath),
    device: droppedFieldsConflictDevice,
    entryKind: 'dropped-fields',
    kind: input.kind,
    relativePath: input.relativePath,
    localValue: input.writtenContent,
    remoteValue: input.keptContent,
  }, nowDate()))
}

/** Whether the inbox still holds the file's dropped-fields entry (not yet restored or discarded). */
export async function hasDroppedFieldsConflict(root: string, relativePath: string) {
  const id = droppedFieldsConflictId(relativePath)
  return parseConflictInbox(await readVaultTextIfPresent(joinVaultPath(root, conflictInboxRelativePath))).some((entry) => entry.id === id)
}

export async function recordLocalSaveConflict(root: string, input: LocalSaveConflictInput) {
  if (!corePlatformApi()?.writeFile) return null
  return recordWholeObjectConflict(root, await localSaveConflictFiles(input))
}

/** A copy of an object's file (SD2): `copyPath` (vault-relative) holds a version of `objectId`. */
export type ObjectCopyFile = { kind: ObjectKind; objectId: string; copyPath: string }

function objectCopyConflictId(copyPath: string) {
  return `object-copy:${copyPath}`
}

/**
 * Sends copies of object files (`task_a 2.toml` and the like, SD2 decision 5) to the conflict
 * inbox, typed `entryKind: 'object-copy'`: the copy is never loaded or indexed as the object. The entry's conflict copy is the
 * copy file itself (ConflictInboxManager reads it as the object's file against the copy, each a
 * side with its blob, SY1): "keep local" keeps the object's file and removes the copy, "keep
 * remote" writes the copy's bytes over the object's file and removes the copy. A copy already in the inbox is not recorded twice.
 */
export async function recordObjectCopyConflicts(root: string, copies: readonly ObjectCopyFile[]) {
  const api = platformApi()
  if (copies.length === 0 || !api?.writeFile) return
  const detectedAt = nowDate().toISOString()
  await updateVaultTextFile(joinVaultPath(root, conflictInboxRelativePath), {
    next: (current) => {
      const entries = parseConflictInbox(current)
      const known = new Set(entries.map((entry) => entry.id))
      const added = copies.filter((copy) => !known.has(objectCopyConflictId(copy.copyPath))).map((copy) => ({
        id: objectCopyConflictId(copy.copyPath),
        objectPath: objectRelativePath(copy.kind, copy.objectId),
        objectType: copy.kind,
        // Who made the copy is unknown: the entry's kind is `entryKind`, never text in `device` (L257).
        device: '',
        autoMergedFields: [],
        pendingFields: [],
        conflictCopyPath: copy.copyPath,
        lifecycle: 'temporary',
        detectedAt,
        entryKind: 'object-copy',
      }))
      return added.length === 0 ? null : `${JSON.stringify([...entries, ...added], null, 2)}\n`
    },
  })
}

/** A text side as git stores it: the blob OID is SHA-1 of `blob <size>\0<bytes>`. */
async function textConflictSide(text: string): Promise<SyncConflictSide> {
  const bytes = new TextEncoder().encode(text)
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`)
  const blob = new Uint8Array(header.length + bytes.length)
  blob.set(header)
  blob.set(bytes, header.length)
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', blob))
  return { blobOid: bytesToHex(digest), size: bytes.length, binary: false, deleted: false }
}

/** Remove this device's save-conflict entry for a path once the in-app version
 *  has been saved (e.g. via "Save Draft Over Latest Base"). */
export async function clearLocalSaveConflict(root: string, relativePath: string) {
  const api = platformApi()
  if (!api?.readFile || !api.writeFile) return
  const id = localSaveConflictId(relativePath)
  const { written } = await updateVaultTextFile(joinVaultPath(root, conflictInboxRelativePath), {
    next: (current) => {
      if (current === null) return null
      const entries = parseConflictInbox(current)
      const remaining = entries.filter((entry) => entry.id !== id)
      return remaining.length === entries.length ? null : `${JSON.stringify(remaining, null, 2)}\n`
    },
  })
  if (!written) return
  // best-effort: deleting the conflict copy is cleanup once its inbox entry is gone
  await api.deleteFile?.(joinVaultPath(root, localSaveConflictCopyPath(relativePath))).catch(() => undefined)
}

export function notifyVaultSaveConflict(detail: VaultSaveConflictEventDetail) {
  if (typeof window === 'undefined') return
  try { dispatchTypedEvent(vaultSaveConflictEvent, window, { detail }) } catch {
    // best-effort: a window that rejects the event still saved the conflict
  }
}
