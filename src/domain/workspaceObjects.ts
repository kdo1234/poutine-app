import { objectKindForId, objectKinds } from './objectKindConfig'
import type { NoteRecord, ObjectKind, ObjectKindRecordMap, PaperRecord, ProjectRecord, SourceRecord, TaskRecord, TranscriptRecord, WorkspaceObject } from './types'

export function isProjectRecord(object: WorkspaceObject): object is ProjectRecord {
  return objectKindForId(object.id) === 'project'
}

export function isTaskRecord(object: WorkspaceObject): object is TaskRecord {
  return objectKindForId(object.id) === 'task'
}

export function isNoteRecord(object: WorkspaceObject): object is NoteRecord {
  return objectKindForId(object.id) === 'note'
}


export function isTranscriptRecord(object: WorkspaceObject): object is TranscriptRecord {
  return objectKindForId(object.id) === 'transcript'
}

export function isPaperRecord(object: WorkspaceObject): object is PaperRecord {
  return objectKindForId(object.id) === 'paper'
}

export function isSourceRecord(object: WorkspaceObject): object is SourceRecord {
  return objectKindForId(object.id) === 'source'
}

/** Every kind's loaded records. */
export type KindRecords = { readonly [K in ObjectKind]: ObjectKindRecordMap[K][] }

/** The objects grouped by the kind their id says, in order: every kind's array is new on any change. */
export function recordsByKind(objects: readonly WorkspaceObject[]): KindRecords
export function recordsByKind(objects: readonly WorkspaceObject[]): unknown {
  const grouped = new Map<string, WorkspaceObject[]>(objectKinds.map((kind) => [kind, []]))
  for (const object of objects) grouped.get(objectKindForId(object.id) ?? '')?.push(object)
  return Object.fromEntries(grouped)
}

/** Every kind's loaded records by id. */
export type RecordsById = { readonly [K in ObjectKind]: Map<string, ObjectKindRecordMap[K]> }

/** One Map per kind, all new whenever `records` is: in a dep array read `byId.task`, never `byId`. */
export function indexRecordsById(records: KindRecords): RecordsById
export function indexRecordsById(records: Readonly<Record<string, ReadonlyArray<{ id: string }>>>): unknown {
  return Object.fromEntries(Object.entries(records).map(([kind, list]) => [kind, new Map(list.map((record) => [record.id, record]))]))
}

export function indexById<T extends { id: string }>(records: T[]) {
  return new Map(records.map((record) => [record.id, record]))
}
