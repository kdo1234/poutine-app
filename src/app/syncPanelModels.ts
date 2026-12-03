import { SYNC_EVENT_LIMIT, isPairingBlockingStatus, type SyncStatus, type SyncPairedDevice } from './syncStateMachine'
import { formatRelative } from '../domain/appLocale'
import type { HeldSyncDeletion, SyncConflictEntry, SyncConflictFieldChange, SyncConflictSide, UnrelatedSyncHistory } from '../platform/syncConflictTypes'
import { formatSourceByteSize } from '../domain/sourceFiles'
import type { SyncConflictVault, VaultConflictInbox } from './syncAdapter'
import { lanPairingCodeEntry } from '../platform/lanPairingInvitation'
import { compareCodePoints } from '../domain/compareCodePoints'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { objectKindForId } from '../domain/objectKindConfig'
import { objectSchemas } from '../domain/objectSchemas'
import { chatConflictLabels } from '../domain/kindData'
import { chatStorageConfig } from '../domain/objectStorage'
import { markdownTextLines } from '../domain/markdownLineEndings'
import { nowDate, nowMs, pad2 } from '../domain/dateKeys'
import { trimTrailingAny } from '../domain/trailingTrim'

/** Shown until a typed pairing code is complete (30 characters, or a scanned QR payload). */
export const PAIRING_CODE_ENTRY_REASON = 'Type the 30-character pairing code shown under the QR code on the other device.'

export function syncEventTimestampLabel(event: TimestampedSyncEvent) {
  return formatSyncTimestamp(event.receivedAt ?? event.device?.lastSeenAt ?? '')
}

/** Format an ISO timestamp as HH:MM:SS.MMM AM/PM (falls back to "now" when
 *  empty, like a live event with no receivedAt). Shared by the event feed and
 *  the persisted "last seen" column. */
function formatSyncTimestamp(rawTimestamp: string | undefined) {
  const date = rawTimestamp ? new Date(rawTimestamp) : nowDate()
  if (Number.isNaN(date.getTime())) return '--:--:--.--- --'
  // 12-hour clock with millisecond precision: HH:MM:SS.MMM AM/PM.
  const hours24 = date.getHours()
  const meridiem = hours24 >= 12 ? 'PM' : 'AM'
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12
  const hh = pad2(hours12)
  const mm = pad2(date.getMinutes())
  const ss = pad2(date.getSeconds())
  const millis = String(date.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${millis} ${meridiem}`
}

export function syncEventDescription(event: SyncEvent, nameByDeviceId?: Map<string, string>) {
  const device = syncEventDeviceLabel(event, nameByDeviceId)
  const message = sentenceFragment(event.message ?? event.status ?? '')
  switch (event.kind) {
    case 'ready':
      return 'Sync is ready.'
    case 'progress': {
      // A sync phase (sending/receiving/merging/…) arrives as event.status. Render a
      // clear, direction-aware sentence instead of the raw enum ("indexed", "complete").
      const phase = syncPhaseLabel(event.status)
      if (phase) return phase
      // Otherwise the native message is already a human sentence ("Discovery found 1
      // service(s)") — show it directly; wrapping it in "Sync reported: …" only adds noise.
      return message ? completeSentence(message) : 'Sync made progress.'
    }
    case 'sync_transport_started':
      return 'Sync transport started.'
    case 'sync_peer_found':
      return `Found sync peer ${device}.`
    case 'sync_peer_connected':
      return `${device} connected for sync.`
    case 'sync_peer_disconnected':
      return `${device} disconnected from sync.`
    case 'sync_transport_error':
      return message ? completeSentence(`Sync transport failed: ${message}`) : 'Sync transport failed.'
    case 'device_found':
      return `Found ${device}.`
    case 'device_lost':
      return `Lost contact with ${device}.`
    case 'paired':
      if (!event.device && message) return completeSentence(message)
      return `Paired with ${device}.`
    case 'pairing_expired':
      return device ? `Pairing code expired for ${device}.` : 'Pairing code expired.'
    case 'pairing_locked':
      return device ? `Pairing locked for ${device}.` : 'Pairing locked.'
    case 'key_rotated':
      return `Rotated the sync key for ${device}.`
    case 'revoked':
      return `Revoked pairing with ${device}.`
    case 'unpair_notice':
      return `${device} revoked this pairing.`
    case 'peer_renamed':
      return `${device} updated its name.`
    case 'security_warning':
      return message ? completeSentence(`Sync reported a security warning: ${message}`) : 'Sync reported a security warning.'
    case 'heads':
      return `Exchanged heads with ${device}.`
    case 'sync_complete':
      if (event.status === 'error') return message ? completeSentence(`Sync failed: ${stripSyncFailedPrefix(message)}`) : 'Sync failed.'
      if (event.status === 'conflict') return message ? completeSentence(`Sync completed with conflicts: ${message}`) : 'Sync completed with conflicts.'
      return message ? completeSentence(`Sync complete: ${stripSyncCompletePrefix(message)}`) : 'Sync complete.'
    case 'sync_conflict_resolved': {
      const target = conflictTargetLabel(event)
      const decision = event.conflictDecision ? ` (${event.conflictDecision})` : ''
      return target ? `Resolved a sync conflict for ${target}${decision}.` : `Resolved a sync conflict${decision}.`
    }
    case 'sync_conflict_updated': {
      const target = conflictTargetLabel(event)
      return target ? `Updated a sync conflict for ${target}.` : 'Updated a sync conflict.'
    }
    case 'cancelled':
      return message ? completeSentence(`Sync was cancelled: ${message}`) : 'Sync was cancelled.'
    case 'error':
      return message ? completeSentence(`Sync failed: ${stripSyncFailedPrefix(message)}`) : 'Sync failed.'
    case 'remote_sync_status':
      if (event.status === 'error') return message ? completeSentence(`Remote sync failed: ${message}`) : 'Remote sync failed.'
      if (event.status === 'conflict') return message ? completeSentence(`Remote sync found conflicts: ${message}`) : 'Remote sync completed with conflicts.'
      return message ? completeSentence(`Remote sync: ${message}`) : 'Remote sync completed.'
    default:
      return message ? completeSentence(message) : 'Sync reported an event.'
  }
}

function syncEventDeviceLabel(event: SyncEvent, nameByDeviceId?: Map<string, string>) {
  const id = event.device?.id
  const name = event.device?.name
  // Some native events carry the device id as the "name" (the emitter had no name
  // handy at connect time). Prefer a real name from the known-device map so the feed
  // reads "Mac connected for sync" instead of "5586f3ce6d7d connected for sync".
  if (name && name !== id) return name
  const mapped = id ? nameByDeviceId?.get(id) : undefined
  return mapped || name || id || 'the selected device'
}

/** Human label for a conflict event: the object's path (basename) if known, else its id. */
function conflictTargetLabel(event: SyncEvent) {
  const path = event.objectPath?.trim()
  if (path) return pathBaseName(path)
  return event.conflictId?.trim() ?? ''
}

function sentenceFragment(value: string) {
  return trimTrailingAny(value.trim(), '.。!?')
}

function completeSentence(value: string) {
  const trimmed = value.trim()
  return /[.。!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`
}

// Avoid "Sync failed: Sync failed: …" when the message already carries the prefix
// (the native layer or an inner formatter may have added it).
function stripSyncFailedPrefix(message: string) {
  return message.replace(/^(?:sync failed:\s*)+/i, '').trim() || message.trim()
}

// The native completion message is already "Sync complete: …", so strip that leading
// prefix before re-wrapping to avoid "Sync complete: Sync complete: no changes."
function stripSyncCompletePrefix(message: string) {
  return message.replace(/^(?:sync complete(?:d)?:\s*)+/i, '').trim() || message.trim()
}

/** Clear, direction-aware label for an in-flight sync phase (event.status). Returns
 *  null for non-phase statuses (e.g. the synthetic 'requested'/'accepted') so the
 *  caller falls back to the event message. The terminal 'complete' phase is omitted
 *  on purpose — it duplicates the sync_complete event and is filtered from the feed. */
function syncPhaseLabel(status: string | undefined): string | null {
  switch (status) {
    case 'committing': return 'Saving your local changes…'
    case 'exchanging_heads': return 'Comparing changes with the other device…'
    case 'sending': return 'Sending your changes to the other device…'
    case 'receiving': return 'Receiving changes from the other device…'
    case 'importing': return 'Importing the received changes…'
    case 'merging': return 'Merging changes from both devices…'
    case 'indexed': return 'Updated the local search index.'
    default: return null
  }
}

function chronologicalSyncEvents(events: TimestampedSyncEvent[]) {
  return events.map((event, index) => ({ event, index })).sort((left, right) => {
    const leftTime = eventSortTime(left.event)
    const rightTime = eventSortTime(right.event)
    if (leftTime !== rightTime) return leftTime - rightTime
    return eventSortOrder(left.event, left.index) - eventSortOrder(right.event, right.index)
  }).map(({ event }) => event)
}

function eventSortTime(event: TimestampedSyncEvent) {
  const rawTimestamp = event.receivedAt ?? event.device?.lastSeenAt ?? ''
  const time = rawTimestamp ? Date.parse(rawTimestamp) : Number.NaN
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time
}

function eventSortOrder(event: TimestampedSyncEvent, fallback: number) {
  return typeof event.receivedOrder === 'number' ? event.receivedOrder : fallback
}

export function newestSyncEvents(events: TimestampedSyncEvent[]) {
  return events.map((event, index) => ({ event, index })).sort((left, right) => {
    const leftTime = eventSortTime(left.event)
    const rightTime = eventSortTime(right.event)
    if (leftTime !== rightTime) return rightTime - leftTime
    return eventSortOrder(right.event, right.index) - eventSortOrder(left.event, left.index)
  }).map(({ event }) => event)
}

export function trimNewestSyncEvents(events: TimestampedSyncEvent[], limit = SYNC_EVENT_LIMIT) {
  return newestSyncEvents(events).slice(0, limit)
}

export type SyncConflictExplanation = {
  localChangedFields: string[]
  remoteChangedFields: string[]
  suggestedMerge: string
  fieldChanges: Array<{
    field: string
    localValue: string
    remoteValue: string
    suggestedValue: string
  }>
}

export type GroupedConflictField = {
  /** The primary inbox entry shown (the newest by detectedAt). UI state is keyed by this. */
  entryId: string
  /** EVERY inbox entry for this (object, field) — duplicates from repeated/stale sync
   *  attempts are folded into one diff but ALL are resolved together so none are orphaned. */
  entryIds: string[]
  field: string // '' = whole-object conflict
  /** Set when the field conflicts for more than "both sides changed it" (see `conflictFieldReasonLabel`). */
  reason?: NonNullable<SyncConflictFieldChange['reason']>
  /** null: that side has no value (Y3) — the file is deleted there (see `deleted`) or the
   *  field is absent. Never folded into "" (an empty value). */
  localValue: string | null
  remoteValue: string | null
  /** The side with no value: it deleted the whole object (field '') or removed the field. */
  deleted: 'local' | 'remote' | null
  /** SY1: a side that is a binary file reads as its size (never decoded or edited); null for text. */
  localBinary: string | null
  remoteBinary: string | null
  localUpdatedAt?: string
  remoteUpdatedAt?: string
  /** Which side is newer by updatedAt (null if unknown/equal). */
  newer: 'local' | 'remote' | null
}

export type GroupedConflict = {
  /** Unique across the mounted vaults (vault root + device + object path). */
  key: string
  /** The vault whose inbox holds these entries: every resolve of the group names it. */
  vaultRoot: string
  objectPath: string
  device: string
  /** A copy of the object's file (SD2, `entryKind` 'object-copy'): the copy, vault-relative. Each copy is its own group. */
  copyPath?: string
  /** A save left out keys and comments the schema doesn't place (SD5, D4, `entryKind`
   *  'dropped-fields'): settled by Restore (keep remote) or Discard (keep local), not per field. */
  droppedFields?: true
  fields: GroupedConflictField[]
  /** Newest side for the whole object (max updatedAt across fields) — for "Keep newest". */
  newestSide: 'local' | 'remote' | null
  /** SY2: an entry was open when the vault was restored from a backup. */
  beforeRestore: boolean
  /** An entry neither side can be kept for until a re-sync records it again (S4). */
  needsResync: boolean
}

function newerSide(localAt?: string, remoteAt?: string): 'local' | 'remote' | null {
  if (!localAt || !remoteAt) return null
  const l = Date.parse(localAt); const r = Date.parse(remoteAt)
  if (Number.isNaN(l) || Number.isNaN(r) || l === r) return null
  return l > r ? 'local' : 'remote'
}

/**
 * Conflicts are stored as one inbox entry per field (id = "device:path#field").
 * Group them by object so a single resolve dialog can list all of an object's
 * conflicting fields with a per-field Local/Remote choice and one Apply.
 */
export function groupSyncConflictsByObject(conflicts: SyncConflictEntry[], vaultRoot = ''): GroupedConflict[] {
  const groups = new Map<string, GroupedConflict>()
  // Newest detectedAt seen per displayed field, so a later record replaces the shown diff.
  const fieldSeenAt = new Map<GroupedConflictField, number>()
  for (const conflict of conflicts) {
    const copyPath = conflict.entryKind === 'object-copy' ? conflict.conflictCopyPath ?? conflict.id : undefined
    const key = copyPath === undefined ? `${vaultRoot}\u0000${conflict.device}\u0000${conflict.objectPath}` : `${vaultRoot}\u0000object-copy\u0000${copyPath}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key, vaultRoot, objectPath: conflict.objectPath, device: conflict.device,
        ...(copyPath === undefined ? {} : { copyPath }),
        ...(conflict.entryKind === 'dropped-fields' ? { droppedFields: true as const } : {}),
        fields: [], newestSide: null, beforeRestore: false, needsResync: false,
      }
      groups.set(key, group)
    }
    if (conflict.beforeRestore) group.beforeRestore = true
    if (conflict.needsResync) group.needsResync = true
    const change = (conflict.fieldChanges ?? [])[0]
    const fieldName = change?.field ?? conflict.pendingFields[0] ?? ''
    const localValue = change?.localValue ?? null
    const remoteValue = change?.remoteValue ?? null
    const deleted = change?.deleted ?? null
    const localBinary = binaryConflictSideLabel(change?.localSide)
    const remoteBinary = binaryConflictSideLabel(change?.remoteSide)
    const detectedAt = Date.parse(conflict.detectedAt ?? '') || 0
    // One diff per (peer, object, field). The inbox can hold several records for the same
    // field — repeated sync rounds, or stale identities of ONE physical peer that share a
    // device name (the group key) — so a single object from a single peer is ONE diff (two
    // text areas), not N. Show the newest by detectedAt; resolve EVERY folded entry id so
    // none are orphaned. Distinct fields stay separate; a different-named peer is a different
    // group, so we never fold across genuinely different devices.
    const existing = group.fields.find((f) => f.field === fieldName)
    if (existing) {
      existing.entryIds.push(conflict.id)
      if (detectedAt >= (fieldSeenAt.get(existing) ?? 0)) {
        fieldSeenAt.set(existing, detectedAt)
        existing.entryId = conflict.id
        existing.localValue = localValue
        existing.remoteValue = remoteValue
        existing.deleted = deleted
        existing.reason = change?.reason
        existing.localBinary = localBinary
        existing.remoteBinary = remoteBinary
        existing.localUpdatedAt = change?.localUpdatedAt
        existing.remoteUpdatedAt = change?.remoteUpdatedAt
        existing.newer = newerSide(change?.localUpdatedAt, change?.remoteUpdatedAt)
      }
      continue
    }
    const field: GroupedConflictField = {
      entryId: conflict.id,
      entryIds: [conflict.id],
      field: fieldName,
      ...(change?.reason ? { reason: change.reason } : {}),
      localValue,
      remoteValue,
      deleted,
      localBinary,
      remoteBinary,
      localUpdatedAt: change?.localUpdatedAt,
      remoteUpdatedAt: change?.remoteUpdatedAt,
      newer: newerSide(change?.localUpdatedAt, change?.remoteUpdatedAt),
    }
    fieldSeenAt.set(field, detectedAt)
    group.fields.push(field)
  }
  for (const group of groups.values()) {
    // Newest side for the whole object = max updatedAt seen across its fields.
    const localMax = Math.max(0, ...group.fields.map((f) => Date.parse(f.localUpdatedAt ?? '') || 0))
    const remoteMax = Math.max(0, ...group.fields.map((f) => Date.parse(f.remoteUpdatedAt ?? '') || 0))
    group.newestSide = localMax && remoteMax && localMax !== remoteMax ? (localMax > remoteMax ? 'local' : 'remote') : null
  }
  return [...groups.values()].sort((left, right) =>
    compareCodePoints(left.objectPath, right.objectPath) || compareCodePoints(left.device, right.device))
}

/** Why the inbox could not merge a field itself, when it is more than "both sides changed it". */
export function conflictFieldReasonLabel(reason: GroupedConflictField['reason']) {
  return reason === 'text-too-large' ? 'This text is over 1 MB, too large to merge automatically. Pick a side, or edit a value first.' : ''
}

/** The line under a conflict's object path in the inbox list. */
export function conflictGroupSummary(group: GroupedConflict) {
  const restored = `${group.beforeRestore ? ' · From before restore' : ''}${group.needsResync ? ` · ${conflictNeedsResyncLabel}` : ''}`
  if (group.copyPath !== undefined) return `Copy at ${group.copyPath}${restored}`
  if (group.droppedFields) return `Fields Poutine doesn't use were removed${restored}`
  return `${group.device} · ${group.fields.length} field${group.fields.length === 1 ? '' : 's'} in conflict${restored}`
}

/** The list's flag on a conflict neither side can be kept for yet (S4). */
export const conflictNeedsResyncLabel = 'Sync again to rebuild'

/** What the resolve dialog says a conflict is and how to settle it. */
export function conflictGroupExplanation(group: GroupedConflict) {
  if (group.copyPath !== undefined) {
    return `A copy of this file is at ${group.copyPath} (another device or a file manager made it). Keep this device's file, or use the copy's text; the copy is removed either way.`
  }
  if (group.droppedFields) {
    return `Fields Poutine doesn't use were removed from ${group.objectPath} when it was saved. Restore writes them back into the file; Discard keeps the file as saved.`
  }
  if (group.needsResync) {
    return `From ${group.device}. This conflict was recorded without both versions of the file, so neither can be kept yet. Sync with ${group.device} again to record it again.`
  }
  return `From ${group.device}. For each field, pick a side to keep — and edit either value first if you want.`
}

/** The lines a dropped-fields entry's Restore would bring back: its remote side's lines that the
 *  file as saved (its local side) does not have, in order, each counted once per occurrence. */
export function droppedFieldsRemovedLines(group: GroupedConflict): string[] {
  const field = group.fields[0]
  if (!group.droppedFields || !field) return []
  const saved = new Map<string, number>()
  for (const line of markdownTextLines(field.localValue ?? '')) saved.set(line, (saved.get(line) ?? 0) + 1)
  return markdownTextLines(field.remoteValue ?? '').filter((line) => {
    const left = saved.get(line) ?? 0
    if (left > 0) {
      saved.set(line, left - 1)
      return false
    }
    return line.trim() !== ''
  })
}

/** One mounted vault's part of the Conflict Inbox: its grouped conflicts, or why its inbox could not be read. */
export type VaultConflictSection = { vault: SyncConflictVault; groups: GroupedConflict[]; heldDeletions: HeldDeletionReview[]; keptHistories: KeptHistoryReview[]; error: string }

/** One peer's held mass deletion (Y2) as the Sync panel reviews it. */
export type HeldDeletionReview = {
  /** Unique across the mounted vaults (vault root + hold id). */
  key: string
  vaultRoot: string
  id: string
  deviceId: string
  paths: string[]
  vaultFileCount: number
  heldAt: string
}

export function heldDeletionReviews(holds: readonly HeldSyncDeletion[], vaultRoot: string): HeldDeletionReview[] {
  return holds.map((hold) => ({
    key: `${vaultRoot}\u0000${hold.id}`,
    vaultRoot,
    id: hold.id,
    deviceId: hold.device,
    paths: Object.keys(hold.files).sort(compareCodePoints),
    vaultFileCount: hold.vaultFileCount,
    heldAt: hold.heldAt,
  }))
}

/** One peer's history this device kept its own over (SY6 "Keep this device's"), which the Sync panel offers to ask about again. */
export type KeptHistoryReview = { key: string; vaultRoot: string; id: string; deviceName: string }

function keptHistoryReviews(histories: readonly UnrelatedSyncHistory[], vaultRoot: string): KeptHistoryReview[] {
  return histories.filter((history) => history.declined).map((history) => ({
    key: `${vaultRoot}\u0000${history.id}`,
    vaultRoot,
    id: history.id,
    deviceName: history.deviceName || history.id,
  }))
}

/** "<Device> deleted N of M files": what the held merge would have removed. */
export function heldDeletionSummary(review: HeldDeletionReview, deviceName: string) {
  return `${deviceName} deleted ${review.paths.length} of ${review.vaultFileCount} files`
}

/**
 * The Conflict Inbox per mounted vault (primary first, as the window lists them): each
 * vault's entries are grouped on their own, so an object path in two vaults stays two
 * groups and every resolve names the vault it belongs to.
 */
export function vaultConflictSections(inboxes: readonly VaultConflictInbox[]): VaultConflictSection[] {
  return inboxes.map((inbox) => ({
    vault: inbox.vault,
    groups: groupSyncConflictsByObject(inbox.conflicts, inbox.vault.path),
    heldDeletions: heldDeletionReviews(inbox.heldDeletions, inbox.vault.path),
    keptHistories: keptHistoryReviews(inbox.unrelatedHistories, inbox.vault.path),
    error: inbox.error,
  }))
}

/** The compact relative time for "this instant" (D7). */
function justNow(): string {
  return formatRelative(0, 0, true)
}

/** Short relative time for conflict who/when, e.g. "2h ago". */
export function relativeTimeShort(iso?: string): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  return formatRelative(t, nowMs(), true)
}

/**
 * The version "Undo" restores an object to after a conflict resolution: the one before the
 * resolution's commit (`entries` newest first). Null when the newest commit of the object is
 * older than the resolution (`resolvedAtMs`, with a little clock slack): the resolution made no
 * commit of it — it waits for the other conflicts of its merge, or it kept the file as it was —
 * so the entry before would be an OLDER version, and restoring it would drop the object's latest
 * edit (STORE-4).
 */
export function resolutionUndoRevision(entries: ReadonlyArray<{ revision: string; committedAt: string }>, resolvedAtMs: number, slackMs = 2_000): string | null {
  const [latest, previous] = entries
  if (!latest || !previous) return null
  const newest = Date.parse(latest.committedAt)
  if (Number.isNaN(newest) || newest < resolvedAtMs - slackMs) return null
  return previous.revision
}

/** Turn a raw field key into a human label: "dueDate"/"due_date" → "Due Date". */
export function humanizeConflictField(field: string): string {
  if (!field) return 'Whole object'
  if (field === '$body') return 'Body' // A6: markdown note body
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/** The label of a conflict's field: the kind's own label for the key (the kind comes from the object path's file name: `task/task_x.toml`), else the key made readable. */
export function conflictFieldLabel(objectPath: string, field: string): string {
  if (field === '$body') return 'Body'
  if (objectPath.startsWith(`${chatStorageConfig.directory}/`)) return chatConflictLabels()[field] ?? humanizeConflictField(field)
  const id = pathBaseName(objectPath).replace(/\.[^.]+$/u, '')
  const kind = objectKindForId(id)
  const label = kind ? objectSchemas[kind].fields.find((candidate) => candidate.key === field)?.label : undefined
  return label ?? humanizeConflictField(field)
}

/** What a conflict side with no value reads as (Y3): a whole object (field '') was
 *  "Deleted", a field was "Removed". */
export function absentConflictSideLabel(field: string): 'Deleted' | 'Removed' {
  return field === '' ? 'Deleted' : 'Removed'
}

/** SY1: what a binary side of a whole-object conflict reads as: its size, never its bytes.
 *  Null for a text side, a deletion, or no side. */
export function binaryConflictSideLabel(side: SyncConflictSide | undefined): string | null {
  if (!side?.binary || side.deleted) return null
  return `Binary file · ${formatSourceByteSize(side.size) || '0 B'}`
}

/** Format a raw TOML value for display: strip quotes, friendly dates/booleans. */
export function formatConflictValue(raw: string): string {
  if (raw == null || raw === '') return 'Empty'
  let value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) {
      return value.includes('T')
        ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
    }
  }
  if (value === 'true') return 'Yes'
  if (value === 'false') return 'No'
  return value
}

export function buildSyncConflictExplanation(conflict: SyncConflictEntry): SyncConflictExplanation {
  const pendingFields = uniqueStrings(conflict.pendingFields)
  const autoMergedFields = uniqueStrings(conflict.autoMergedFields)
  const detailByField = new Map((conflict.fieldChanges ?? []).map((change) => [change.field, change]))
  // A whole-object entry (a copy of an object's file, an unsaved in-app save) has field '':
  // its diff is kept, so it is never filtered out with the blank names of the field lists.
  const allFields = Array.from(new Set([...pendingFields, ...autoMergedFields, ...(conflict.fieldChanges ?? []).map((change) => change.field.trim())]))
  const fieldChanges = allFields.map((field) => {
    const detail = detailByField.get(field)
    const autoMerged = autoMergedFields.includes(field)
    return {
      field,
      localValue: detail?.deleted === 'local' ? absentConflictSideLabel(field) : detail?.localValue ?? (autoMerged ? 'Unchanged or already merged' : 'Changed locally'),
      remoteValue: detail?.deleted === 'remote' ? absentConflictSideLabel(field) : detail?.remoteValue ?? (autoMerged ? 'Merged from remote' : 'Changed remotely'),
      suggestedValue: detail?.suggestedValue ?? suggestedFieldValueLabel(detail?.suggestedSource, autoMerged),
    }
  })

  return {
    localChangedFields: pendingFields,
    remoteChangedFields: uniqueStrings([...pendingFields, ...autoMergedFields]),
    suggestedMerge: syncConflictSuggestedMerge(conflict, pendingFields, autoMergedFields),
    fieldChanges,
  }
}

function uniqueStrings(values: readonly string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
}

function suggestedFieldValueLabel(source: 'local' | 'remote' | 'manual' | undefined, autoMerged: boolean) {
  if (source === 'local') return 'Keep local value'
  if (source === 'remote') return 'Use remote value'
  if (autoMerged) return 'Already merged'
  return 'Needs your choice'
}

function syncConflictSuggestedMerge(conflict: SyncConflictEntry, pendingFields: readonly string[], autoMergedFields: readonly string[]) {
  if (conflict.manualMergePath) return `Review the prepared merge at ${conflict.manualMergePath}, then apply it.`
  if (pendingFields.length === 0 && autoMergedFields.length > 0) return `Use the auto-merged ${fieldCountLabel(autoMergedFields.length)}.`
  if (autoMergedFields.length > 0) return `Keep auto-merged ${autoMergedFields.join(', ')} and choose values for ${pendingFields.join(', ')}.`
  if (pendingFields.length > 0) return `Choose local or remote values for ${pendingFields.join(', ')}, or prepare a selected-field merge.`
  return conflict.conflictCopyPath
    ? 'Compare the local object with the remote copy, then choose how to resolve it.'
    : 'Choose whether the local or remote version should win.'
}

function fieldCountLabel(count: number) {
  return `${count} field${count === 1 ? '' : 's'}`
}

const DISCOVERED_DEVICE_TTL_MS = 2 * 60 * 1000
export function isProvisionalPeripheralRow(device: { id: string; publicKey?: unknown; peripheralId?: string }) {
  // A provisional row is a Bluetooth peripheral discovered before its identity
  // (publicKey) resolved — identified by a CoreBluetooth `peripheralId`. LAN peers
  // always advertise their real device id + name (the publicKey is simply empty until
  // paired), and an iOS device id is itself a UUID — so a UUID-shaped id must NOT be
  // treated as provisional, or every nearby iOS LAN peer is hidden from the list.
  return !device.publicKey && Boolean(device.peripheralId)
}

function eventReachabilityTime(event: TimestampedSyncEvent) {
  const rawTimestamp = event.receivedAt ?? event.device?.lastSeenAt ?? ''
  const time = rawTimestamp ? Date.parse(rawTimestamp) : Number.NaN
  return Number.isNaN(time) ? Number.NaN : time
}

export function syncResultHasConflicts(event: TimestampedSyncEvent) {
  return (event.kind === 'error' || event.kind === 'sync_complete')
    && (event.status === 'conflict' || (typeof event.conflicts === 'number' && event.conflicts > 0))
}

/** The status line the pairing card shows: a pairing handshake in flight or one that failed with the pairing class. */
export function isPairingPanelStatus(status: SyncStatus) {
  return isPairingBlockingStatus(status)
}

export function isPairingAdvertiseFailureStatus(status: SyncStatus) {
  return status.kind === 'error' && status.advertiseFailure === true
}

export function isActiveSyncStatus(status: SyncStatus) {
  return status.kind === 'progress' && status.phase === 'syncing'
}

export function pairDisabledReasons(
  pairingCode: string,
  localIdentity?: { deviceId?: string; publicKey?: string },
) {
  const reasons: string[] = []
  if (localIdentity && (!localIdentity.deviceId || !localIdentity.publicKey)) reasons.push('This device identity is still loading.')
  if (lanPairingCodeEntry(pairingCode) !== 'complete') reasons.push(PAIRING_CODE_ENTRY_REASON)
  return reasons
}

export function syncDisabledReasons(
  selectedDevice: { id?: string } | undefined,
  localIdentity?: { deviceId?: string; publicKey?: string },
  isSyncing = false,
) {
  const reasons: string[] = []
  if (!selectedDevice?.id) reasons.push('Select a paired device.')
  if (localIdentity && (!localIdentity.deviceId || !localIdentity.publicKey)) reasons.push('This device identity is still loading.')
  if (isSyncing) reasons.push('Sync is already running.')
  return reasons
}

export type DiscoveredSyncDevice = {
  id: string
  name: string
  peripheralId?: string
  publicKey?: NonNullable<SyncEvent['device']>['publicKey']
}

export function mergeDiscoveredDevices(events: TimestampedSyncEvent[]) {
  type DiscoveredDevice = DiscoveredSyncDevice
  const byId = new Map<string, DiscoveredDevice>()
  const idByPeripheralId = new Map<string, string>()
  const newestEventTime = events.reduce((newest, event) => {
    const time = typeof event.receivedAt === 'string' ? Date.parse(event.receivedAt) : Number.NaN
    if (Number.isNaN(time)) return newest
    return Number.isNaN(newest) ? time : Math.max(newest, time)
  }, Number.NaN)
  const now = Number.isNaN(newestEventTime) ? nowMs() : newestEventTime

  for (const event of chronologicalSyncEvents(events)) {
    const device = event.device
    if (!device?.id) continue
    if (event.kind === 'device_lost') {
      const currentKey = device.peripheralId ? idByPeripheralId.get(device.peripheralId) : undefined
      byId.delete(device.id)
      if (currentKey) byId.delete(currentKey)
      if (device.peripheralId) idByPeripheralId.delete(device.peripheralId)
      continue
    }
    if (event.kind === 'pairing_expired' || event.kind === 'pairing_locked' || event.kind === 'paired') {
      const candidate = byId.get(device.id)
      byId.delete(device.id)
      if (candidate?.peripheralId) idByPeripheralId.delete(candidate.peripheralId)
      continue
    }
    if (event.kind !== 'device_found') continue
    const receivedAt = typeof event.receivedAt === 'string' ? Date.parse(event.receivedAt) : now
    if (!Number.isNaN(receivedAt) && now - receivedAt > DISCOVERED_DEVICE_TTL_MS) continue

    const currentKey = device.peripheralId ? idByPeripheralId.get(device.peripheralId) : undefined
    const existing = byId.get(device.id) ?? (currentKey ? byId.get(currentKey) : undefined)
    const nextId = device.id
    if (existing && existing.id !== nextId) byId.delete(existing.id)
    if (device.peripheralId) idByPeripheralId.set(device.peripheralId, nextId)
    byId.set(nextId, {
      id: nextId,
      name: device.name || existing?.name || device.id,
      publicKey: device.publicKey ?? existing?.publicKey,
      ...(device.peripheralId ?? existing?.peripheralId ? { peripheralId: device.peripheralId ?? existing?.peripheralId } : {}),
    })
  }

  return [...byId.values()]
}

export function reachablePairedDeviceIdsFromEvents(events: TimestampedSyncEvent[], now = nowMs()) {
  const reachableIds = new Set<string>()
  // Freshness is measured against WALL-CLOCK `now`, not the newest event time. Anchoring
  // to the newest event froze "now" when events stopped arriving, so a peer that left
  // without a device_lost stayed "reachable" forever and auto-sync kept targeting it.

  for (const event of chronologicalSyncEvents(events)) {
    if (!event.device?.id) continue
    const receivedAt = eventReachabilityTime(event)
    const effectiveReceivedAt = Number.isNaN(receivedAt) ? now : receivedAt
    const isFresh = now - effectiveReceivedAt <= DISCOVERED_DEVICE_TTL_MS
    // `device_found` (peerDiscovered) counts too: the native sync_peer_found
    // fires only for ALREADY-paired peers, so a device discovered while still
    // unpaired and then paired would otherwise look unreachable even though it
    // is right there on the network. A fresh discovery of any kind = reachable.
    if ((event.kind === 'sync_peer_found' || event.kind === 'sync_peer_connected' || event.kind === 'device_found') && isFresh) {
      reachableIds.add(event.device.id)
    }
    // NOTE: sync_peer_disconnected is deliberately NOT cleared here. That event
    // means the connection MANAGER's persistent socket dropped — not that the peer
    // left the network. Reachability is a discovery fact (it's still advertising,
    // last-seen is fresh), so a flaky control connection must not flip a present
    // peer to "Not reachable". The manager's connect/disconnect drives "Connected".
    if (event.kind === 'sync_transport_error' || event.kind === 'device_lost') {
      reachableIds.delete(event.device.id)
    }
  }

  return reachableIds
}

// The connection manager re-asserts sync_peer_connected on a ~45s heartbeat, so a healthy
// connection refreshes well within this window; a stale "Connected" left by a MISSED
// disconnect (app backgrounded, event dropped) ages out instead of sticking forever.
const CONNECTED_TTL_MS = 150 * 1000

/** Devices with a live persistent connection: driven by the manager's explicit
 *  `sync_peer_connected` / `sync_peer_disconnected` events (connected until disconnected),
 *  but bounded by a freshness TTL against wall-clock `now` so a missed disconnect can't
 *  leave a peer wrongly "Connected" indefinitely. The 45s heartbeat keeps real connections
 *  fresh, so the TTL never wrongly expires a healthy one. */
export function connectedDeviceIdsFromEvents(events: TimestampedSyncEvent[], now = nowMs()) {
  const connectedAt = new Map<string, number>()
  for (const event of chronologicalSyncEvents(events)) {
    if (!event.device?.id) continue
    if (event.kind === 'sync_peer_connected') {
      const t = eventReachabilityTime(event)
      connectedAt.set(event.device.id, Number.isNaN(t) ? now : t)
    }
    if (event.kind === 'sync_peer_disconnected' || event.kind === 'sync_transport_error' || event.kind === 'device_lost') {
      connectedAt.delete(event.device.id)
    }
  }
  const connectedIds = new Set<string>()
  for (const [id, t] of connectedAt) {
    if (now - t <= CONNECTED_TTL_MS) connectedIds.add(id)
  }
  return connectedIds
}

/** Direction of each currently-connected device: 'outbound' (we dialed them) or
 *  'inbound' (they dialed us), from the latest fresh `sync_peer_connected`. Same TTL +
 *  clear rules as connectedDeviceIdsFromEvents so it lines up with the `connected` flag.
 *  A connect event without a direction (older peer) keeps the last known one. */
export function connectionDirectionByDevice(events: TimestampedSyncEvent[], now = nowMs()) {
  const connectedAt = new Map<string, number>()
  const direction = new Map<string, 'inbound' | 'outbound'>()
  for (const event of chronologicalSyncEvents(events)) {
    if (!event.device?.id) continue
    if (event.kind === 'sync_peer_connected') {
      const t = eventReachabilityTime(event)
      connectedAt.set(event.device.id, Number.isNaN(t) ? now : t)
      if (event.direction === 'inbound' || event.direction === 'outbound') direction.set(event.device.id, event.direction)
    }
    if (event.kind === 'sync_peer_disconnected' || event.kind === 'sync_transport_error' || event.kind === 'device_lost') {
      connectedAt.delete(event.device.id)
      direction.delete(event.device.id)
    }
  }
  const result = new Map<string, 'inbound' | 'outbound'>()
  for (const [id, t] of connectedAt) {
    const dir = direction.get(id)
    if (dir && now - t <= CONNECTED_TTL_MS) result.set(id, dir)
  }
  return result
}

export function mergePairedDevices(events: TimestampedSyncEvent[]) {
  const byId = new Map<string, { id: string; name: string; publicKey?: NonNullable<SyncEvent['device']>['publicKey']; syncKeyAgreementPublicKey?: string }>()
  for (const event of chronologicalSyncEvents(events)) {
    if (event.kind !== 'paired') continue
    const device = event.device
    if (!device?.id) continue
    const existing = byId.get(device.id)
    byId.set(device.id, {
      id: device.id,
      name: device.name || existing?.name || device.id,
      publicKey: device.publicKey ?? existing?.publicKey,
      syncKeyAgreementPublicKey: device.syncKeyAgreementPublicKey ?? existing?.syncKeyAgreementPublicKey,
    })
  }
  return [...byId.values()]
}

export function mergePairedDeviceList(devices: SyncPairedDevice[]) {
  const byId = new Map<string, SyncPairedDevice>()
  for (const device of devices) {
    if (!device.id || !device.publicKey || !device.keyAgreementPublicKey) continue
    const existing = byId.get(device.id)
    byId.set(device.id, {
      id: device.id,
      name: device.name || existing?.name || device.id,
      publicKey: device.publicKey,
      keyAgreementPublicKey: device.keyAgreementPublicKey,
    })
  }
  return [...byId.values()]
}

function latestEventOfKind(events: TimestampedSyncEvent[], kinds: readonly SyncEvent['kind'][]) {
  return newestSyncEvents(events).find((event) => kinds.includes(event.kind))
}

function latestEventMatching(events: TimestampedSyncEvent[], predicate: (event: TimestampedSyncEvent) => boolean) {
  return newestSyncEvents(events).find(predicate)
}

function eventSummary(event: TimestampedSyncEvent | undefined) {
  if (!event) return 'None'
  const code = event.errorCode ? ` · ${event.errorCode}` : ''
  return `${syncEventTimestampLabel(event)} · ${syncEventDescription(event)}${code}`
}

/** A single row in the unified device list — a device may be paired, reachable,
 *  nearby, or any combination. The list filters narrow this set; the per-row
 *  actions (Sync / Unpair) are driven by these flags. Pairing is by typed code,
 *  not from a row. */
export type UnifiedSyncDeviceRow = {
  id: string
  name: string
  paired: boolean
  reachable: boolean
  /** A live/recent sync connection to this device (sync_peer_connected window). */
  connected: boolean
  /** When connected: 'outbound' (we dialed them) or 'inbound' (they dialed us). */
  connectionDirection?: 'inbound' | 'outbound'
  lastSeen: string
  /** Formatted time of the last successful sync with this device, or '' if never.
   *  Sourced from the persisted per-device last-run map, NOT the event log. */
  lastSync: string
  /** Present when the device is paired — used for Sync / Unpair commands. */
  pairedDevice?: SyncPairedDevice
  /** Present when the device was discovered nearby — used for the Pair command. */
  nearbyDevice?: DiscoveredSyncDevice
}

/** Merge paired devices (Keychain) and nearby discovered devices into one list,
 *  keyed by device id, excluding this device. Paired devices sort first. */
export function buildUnifiedSyncDeviceRows(params: {
  pairedDevices: SyncPairedDevice[]
  discoveredDevices: DiscoveredSyncDevice[]
  reachableDeviceIds: Set<string>
  connectedDeviceIds?: Set<string>
  connectionDirectionByDevice?: Map<string, 'inbound' | 'outbound'>
  events: TimestampedSyncEvent[]
  localDeviceId?: string
  persistedLastSeen?: Record<string, string>
  /** Persisted per-device last successful sync (deviceId → ISO). Not the events log. */
  lastSyncByDevice?: Record<string, string>
}): UnifiedSyncDeviceRow[] {
  const { pairedDevices, discoveredDevices, reachableDeviceIds, connectedDeviceIds, connectionDirectionByDevice, events, localDeviceId, persistedLastSeen, lastSyncByDevice } = params
  const isConnected = (id: string) => connectedDeviceIds?.has(id) ?? false
  const directionFor = (id: string) => connectionDirectionByDevice?.get(id)
  // These columns can show values that are days old (a persisted last-sync/last-seen survives
  // restarts). A bare clock time ("03:14 PM") makes a 3-day-old sync look like it happened
  // today, so use a days-aware relative label ("just now" / "5m ago" / "3d ago") instead.
  const lastSyncFor = (id: string) => {
    const iso = lastSyncByDevice?.[id]
    return iso ? (relativeTimeShort(iso) || justNow()) : ''
  }
  const newestEvents = newestSyncEvents(events)
  const lastSeenFor = (id: string) => {
    const latest = newestEvents.find((event) => event.device?.id === id)
    if (latest) return relativeTimeShort(latest.receivedAt ?? latest.device?.lastSeenAt) || justNow()
    // No live event this session — fall back to the disk-backed last-seen so a
    // row isn't "Never" just because the app restarted.
    const persisted = persistedLastSeen?.[id]
    return persisted ? (relativeTimeShort(persisted) || 'Never') : 'Never'
  }
  const byId = new Map<string, UnifiedSyncDeviceRow>()
  for (const device of pairedDevices) {
    if (!device.id || device.id === localDeviceId) continue
    byId.set(device.id, {
      id: device.id,
      name: device.name || device.id,
      paired: true,
      reachable: reachableDeviceIds.has(device.id),
      connected: isConnected(device.id),
      connectionDirection: directionFor(device.id),
      lastSeen: lastSeenFor(device.id),
      lastSync: lastSyncFor(device.id),
      pairedDevice: device,
    })
  }
  for (const device of discoveredDevices) {
    if (!device.id || device.id === localDeviceId) continue
    const existing = byId.get(device.id)
    if (existing) {
      existing.nearbyDevice = device
      existing.reachable = existing.reachable || reachableDeviceIds.has(device.id)
      // Prefer the live advertised name over a stored paired record whose name is
      // just the device id (e.g. paired before device names were captured) — the
      // peer is broadcasting its real name right now, so show it.
      if ((!existing.name || existing.name === existing.id) && device.name && device.name !== device.id) {
        existing.name = device.name
      }
      continue
    }
    byId.set(device.id, {
      id: device.id,
      name: device.name || device.id,
      paired: false,
      reachable: reachableDeviceIds.has(device.id),
      connected: isConnected(device.id),
      connectionDirection: directionFor(device.id),
      lastSeen: lastSeenFor(device.id),
      lastSync: lastSyncFor(device.id),
      nearbyDevice: device,
    })
  }
  // Sort alphabetically by device id.
  return [...byId.values()].sort((left, right) => compareCodePoints(left.id, right.id))
}

export type DeviceFilterKey = 'paired' | 'reachable' | 'connected'

/** Filter the unified device list. Each filter, when on, restricts the list to
 *  devices with that attribute (AND semantics); all off shows everything. A
 *  filter is only applied when it's applicable (see deviceFilterIsApplicable),
 *  so a stale toggle for a now-hidden checkbox can't strand the list. */
export function filterUnifiedSyncDeviceRows(
  rows: UnifiedSyncDeviceRow[],
  filters: Partial<Record<DeviceFilterKey, boolean>>,
): UnifiedSyncDeviceRow[] {
  const active = (['paired', 'reachable', 'connected'] as DeviceFilterKey[])
    .filter((key) => filters[key] && deviceFilterIsApplicable(rows, key))
  return rows.filter((row) => active.every((key) => row[key]))
}

/** Whether a filter checkbox is worth showing: there must be more than one
 *  device AND the rows must hold both values for that attribute (some true, some
 *  false) so the filter actually partitions the list. */
export function deviceFilterIsApplicable(rows: UnifiedSyncDeviceRow[], key: DeviceFilterKey): boolean {
  if (rows.length <= 1) return false
  let hasTrue = false
  let hasFalse = false
  for (const row of rows) {
    if (row[key]) hasTrue = true
    else hasFalse = true
    if (hasTrue && hasFalse) return true
  }
  return false
}

/** Insert a zero-width break opportunity after each dash so a long device id
 *  (e.g. a UUID) wraps on its dashes instead of overflowing or breaking
 *  mid-segment. */
export function deviceIdWithDashBreaks(id: string): string {
  return id.replace(/-/g, '-​')
}

function deviceDiagnosticRows(
  pairedDevices: SyncPairedDevice[],
  reachableDeviceIds: Set<string>,
  events: TimestampedSyncEvent[],
) {
  const newestEvents = newestSyncEvents(events)
  return pairedDevices.map((device) => {
    const latestDeviceEvent = newestEvents.find((event) => event.device?.id === device.id)
    return {
      id: device.id,
      name: device.name,
      reachable: reachableDeviceIds.has(device.id),
      lastSeen: latestDeviceEvent ? syncEventTimestampLabel(latestDeviceEvent) : 'Never',
    }
  })
}

export function buildSyncDiagnosticsModel({
  events,
  pairedDevices,
  reachableDeviceIds,
  status,
}: {
  events: TimestampedSyncEvent[]
  pairedDevices: SyncPairedDevice[]
  reachableDeviceIds: Set<string>
  status: SyncStatus
}) {
  const latestError = latestEventMatching(events, (event) => event.kind === 'error' || event.kind === 'sync_transport_error' || Boolean(event.errorCode))
  const nativeLogs = newestSyncEvents(events)
    .filter((event) => event.kind === 'progress' || event.kind === 'error' || event.kind === 'sync_transport_error' || event.kind === 'security_warning')
    .slice(0, 8)
  return {
    pairedDeviceRows: deviceDiagnosticRows(pairedDevices, reachableDeviceIds, events),
    reachableDeviceRows: deviceDiagnosticRows(pairedDevices.filter((device) => reachableDeviceIds.has(device.id)), reachableDeviceIds, events),
    transportState: status.message ? `${status.kind}: ${status.message}` : status.kind,
    lastHandshake: eventSummary(latestEventOfKind(events, ['paired', 'heads', 'sync_peer_connected', 'sync_transport_started'])),
    lastError: eventSummary(latestError),
    nativeLogs,
  }
}
