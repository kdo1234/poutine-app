import { randomIdText } from '../domain/ids'
import { mechanicalWriteDraftField } from '../domain/draftFirst'
import { useInsertionEffect, useEffect, useRef, useState } from 'react'
import {
  applyDraftSnapshot,
  changedDraftFields,
  cloneDraftSnapshot,
  draftSnapshotsEqual,
  removeFirstMatchingEntry,
  shouldRecordDraftChange,
  trimObjectEditHistory,
  type ObjectFieldUndoEntry,
  type ObjectDraftSnapshot,
} from '../app/objectEditHistory'
import { fieldUndoTurnId, registerFieldUndoSessionFinish } from '../app/fieldUndoSession'
import { nowDate, nowMs } from '../domain/dateKeys'

export function useObjectDrafts() {
  const [objectFieldDrafts, setObjectFieldDrafts] = useState<Record<string, Record<string, unknown>>>({})
  const objectFieldDraftsRef = useRef<Record<string, Record<string, unknown>>>({})
  const [fieldUndoEntries, setFieldUndoEntries] = useState<ObjectFieldUndoEntry[]>([])
  const fieldUndoEntriesRef = useRef<ObjectFieldUndoEntry[]>([])

  function setFieldUndoHistory(next: ObjectFieldUndoEntry[]) {
    fieldUndoEntriesRef.current = next
    setFieldUndoEntries(next)
  }

  // One entry per field until blur or save. previousDraft stays the session start, not the last keystroke.
  const openFieldUndoSessionRef = useRef<OpenFieldUndoSession | null>(null)

  function finishFieldUndoSession(objectKey?: string) {
    const open = openFieldUndoSessionRef.current
    if (!open) return
    if (objectKey !== undefined && open.objectKey !== objectKey) return
    openFieldUndoSessionRef.current = null
  }

  const finishFieldUndoSessionRef = useRef(finishFieldUndoSession)
  useInsertionEffect(() => { finishFieldUndoSessionRef.current = finishFieldUndoSession })
  useEffect(() => registerFieldUndoSessionFinish((objectKey) => finishFieldUndoSessionRef.current(objectKey)), [])

  function recordFieldUndo(objectKey: string, previousDraft: ObjectDraftSnapshot, nextDraft: Record<string, unknown>) {
    if (!shouldRecordDraftChange(previousDraft, nextDraft)) return
    const changed = changedDraftFields(previousDraft, nextDraft)
    const turnId = fieldUndoTurnId()
    const open = openFieldUndoSessionRef.current
    const sameObject = open?.objectKey === objectKey
    const sameTurn = sameObject && open.turnId === turnId
    const sameField = sameObject && draftSnapshotsEqual(previousDraft, open.lastDraft) && changed.some((field) => open.fields.includes(field))
    if (open && (sameTurn || sameField)) {
      const fromStart = changedDraftFields(open.sessionStart, nextDraft)
      open.lastDraft = cloneDraftSnapshot(nextDraft)
      open.turnId = turnId
      for (const field of changed) if (!open.fields.includes(field)) open.fields.push(field)
      if (fromStart.length === 0) {
        if (open.entryId) {
          setFieldUndoHistory(fieldUndoEntriesRef.current.filter((entry) => entry.id !== open.entryId))
          open.entryId = null
        }
        return
      }
      if (open.entryId) {
        const entryId = open.entryId
        const updated = fieldUndoEntriesRef.current.map((entry) => entry.id === entryId
          ? { ...entry, nextDraft: { ...nextDraft }, changedFields: fromStart }
          : entry)
        if (updated.some((entry) => entry.id === entryId)) {
          setFieldUndoHistory(updated)
          return
        }
      }
      const entry = makeFieldUndoEntry(objectKey, open.sessionStart, nextDraft, fromStart)
      open.entryId = entry.id
      setFieldUndoHistory(trimObjectEditHistory([entry, ...fieldUndoEntriesRef.current]))
      return
    }
    const entry = makeFieldUndoEntry(objectKey, previousDraft, nextDraft, changed)
    openFieldUndoSessionRef.current = {
      objectKey,
      turnId,
      sessionStart: cloneDraftSnapshot(previousDraft),
      lastDraft: cloneDraftSnapshot(nextDraft),
      fields: [...changed],
      entryId: entry.id,
    }
    setFieldUndoHistory(trimObjectEditHistory([entry, ...fieldUndoEntriesRef.current]))
  }

  function draftField<T>(objectKey: string, field: string, fallback: T): T {
    const value = objectFieldDrafts[objectKey]?.[field]
    return value !== undefined ? (value as T) : fallback
  }
  function draftFieldRef<T>(objectKey: string, field: string, fallback: T): T {
    const value = objectFieldDraftsRef.current[objectKey]?.[field]
    return value !== undefined ? (value as T) : fallback
  }
  function patchDraft(objectKey: string, field: string, value: unknown): void {
    patchDrafts(objectKey, { [field]: value })
  }
  /** A patch without the mechanical-write field is a user edit and clears an earlier mechanical intent. */
  function patchDrafts(objectKey: string, fields: Record<string, unknown>): void {
    const previous = cloneDraftSnapshot(objectFieldDraftsRef.current[objectKey])
    const patched = (draft: Record<string, unknown> | undefined) => {
      const { [mechanicalWriteDraftField]: earlier, ...rest } = { ...(draft ?? {}), ...fields }
      return mechanicalWriteDraftField in fields ? { ...rest, [mechanicalWriteDraftField]: earlier } : rest
    }
    const nextDraft = patched(objectFieldDraftsRef.current[objectKey])
    recordFieldUndo(objectKey, previous, nextDraft)
    setObjectFieldDrafts((current) => ({ ...current, [objectKey]: patched(current[objectKey]) }))
    objectFieldDraftsRef.current = { ...objectFieldDraftsRef.current, [objectKey]: nextDraft }
  }
  function restoreDraftSnapshot(objectKey: string, snapshot: ObjectDraftSnapshot): void {
    setObjectFieldDrafts((current) => applyDraftSnapshot(current, objectKey, snapshot))
    objectFieldDraftsRef.current = applyDraftSnapshot(objectFieldDraftsRef.current, objectKey, snapshot)
  }
  function undoLastFieldChange(objectKey?: string): ObjectFieldUndoEntry | undefined {
    const { entry, rest } = removeFirstMatchingEntry(fieldUndoEntriesRef.current, (item) => !objectKey || item.objectKey === objectKey)
    if (!entry) return undefined
    if (openFieldUndoSessionRef.current?.entryId === entry.id) openFieldUndoSessionRef.current = null
    setFieldUndoHistory(rest)
    restoreDraftSnapshot(entry.objectKey, entry.previousDraft)
    return entry
  }
  function canUndoFieldChange(objectKey?: string): boolean {
    return fieldUndoEntriesRef.current.some((item) => !objectKey || item.objectKey === objectKey)
  }
  function clearDraft(objectKey: string): void {
    finishFieldUndoSession(objectKey)
    setObjectFieldDrafts((current) => {
      const next = { ...current }
      delete next[objectKey]
      return next
    })
    const nextDrafts = { ...objectFieldDraftsRef.current }
    delete nextDrafts[objectKey]
    objectFieldDraftsRef.current = nextDrafts
  }
  function clearDraftField(objectKey: string, field: string): void {
    const open = openFieldUndoSessionRef.current
    if (open?.objectKey === objectKey && open.fields.includes(field)) finishFieldUndoSession(objectKey)
    setObjectFieldDrafts((current) => {
      const existing = current[objectKey]
      if (!existing) return current
      const restFields = { ...existing }
      delete restFields[field]
      if (Object.keys(restFields).length !== 0) return { ...current, [objectKey]: restFields }
      const next = { ...current }
      delete next[objectKey]
      return next
    })
    const existing = objectFieldDraftsRef.current[objectKey]
    if (existing) {
      const restFields = { ...existing }
      delete restFields[field]
      const nextDrafts = { ...objectFieldDraftsRef.current }
      if (Object.keys(restFields).length === 0) delete nextDrafts[objectKey]
      else nextDrafts[objectKey] = restFields
      objectFieldDraftsRef.current = nextDrafts
    }
  }
  function hasDraft(objectKey: string, field: string): boolean {
    return objectFieldDrafts[objectKey]?.[field] !== undefined
  }

  return {
    objectFieldDrafts,
    setObjectFieldDrafts,
    objectFieldDraftsRef,
    draftField,
    draftFieldRef,
    patchDraft,
    patchDrafts,
    clearDraft,
    clearDraftField,
    hasDraft,
    fieldUndoEntries,
    undoLastFieldChange,
    canUndoFieldChange,
    finishFieldUndoSession,
    restoreDraftSnapshot,
  }
}

type OpenFieldUndoSession = {
  objectKey: string
  turnId: number
  sessionStart: ObjectDraftSnapshot
  lastDraft: ObjectDraftSnapshot
  fields: string[]
  entryId: string | null
}

function makeFieldUndoEntry(
  objectKey: string,
  previousDraft: ObjectDraftSnapshot,
  nextDraft: Record<string, unknown>,
  changedFields: string[],
): ObjectFieldUndoEntry {
  return {
    id: `${nowMs()}:${objectKey}:${randomIdText(10)}`,
    objectKey,
    previousDraft: cloneDraftSnapshot(previousDraft),
    nextDraft: { ...nextDraft },
    changedFields,
    createdAt: nowDate().toISOString(),
  }
}
