import type { ObjectKind, ObjectKindRecordMap, WorkspaceObject } from '../domain/types'

/** The record a draft panel opened with, by object id (APP-2: each panel's own), until its panel closes. */
const opened = new Map<string, WorkspaceObject>()

export function rememberOpenedDraft(record: WorkspaceObject) { opened.set(record.id, record) }
export function openedDraftRecord<K extends ObjectKind>(_kind: K, objectId: string) {
  return opened.get(objectId) as ObjectKindRecordMap[K] | undefined
}
export function forgetOpenedDraft(objectId: string) { opened.delete(objectId) }

/** Opens `record` as a draft: nothing is written until an edit. `typed` is what the user typed before opening, which counts as an edit. */
export function openDraftRecord(record: WorkspaceObject, typed: Record<string, unknown>, patchDrafts: (key: string, fields: Record<string, unknown>) => void, open: () => void) {
  rememberOpenedDraft(record)
  if (Object.keys(typed).length > 0) patchDrafts(record.id, typed)
  open()
}
