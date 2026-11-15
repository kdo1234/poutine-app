import { recordWithDefaults } from '../domain/newRecord'
// R15d: one record fixture per kind, built from the kind registry, plus the copied test helpers
// (deferred, ok/failed mutation reports). Local `function <kind>Record` builders in tests are
// banned by the local-record-fixtures ratchet (RAT-1); R33 drives the remaining copies to zero.
import {
  makeEmptyObjectMutationReport,
  type ObjectMutationOperation,
  type ObjectMutationReport,
  type ObjectMutationSource,
} from '../app/objectMutationCoordinator'
import { isRowFieldType, objectSchemas, type ObjectFieldSchema, type ObjectSchema } from '../domain/objectSchemas'
import type {
  NoteRecord,
  ObjectKind,
  ObjectKindRecordMap,
  PaperRecord,
  PersonRecord,
  ProjectRecord,
  SourceRecord,
  TaskRecord,
  TranscriptRecord,
} from '../domain/types'
import { failedObjectMutationReport, okObjectMutationReport } from './objectMutationReportFixtures'

const createdAt = '2026-06-27T10:00:00.000Z'
const updatedAt = '2026-06-27T10:05:00.000Z'
const fixtureDate = '2026-06-27'

const requiredText: Readonly<Record<string, string>> = {
  firstName: 'Alex',
  lastName: 'Example',
  name: 'Sample',
  title: 'Sample',
  body: 'Sample',
  uri: 'https://example.test',
}

function cloneDefault(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice()
  if (value && typeof value === 'object') return { ...value }
  return value
}

function sampleValue(kind: ObjectKind, schema: ObjectSchema, schemaField: ObjectFieldSchema): unknown {
  if (schemaField.key === 'id') return `${kind}_fixture`
  if (schemaField.key === 'createdAt') return createdAt
  if (schemaField.key === 'updatedAt') return updatedAt
  if (schemaField.default !== undefined) return cloneDefault(schemaField.default)
  if (!schemaField.required) return undefined
  if (schemaField.type === 'enum') return schemaField.enumValues?.[0]
  if (schemaField.type === 'string' || schemaField.type === 'text') {
    if (schemaField.key === schema.displayField) return requiredText[schemaField.key] ?? 'Sample'
    return requiredText[schemaField.key] ?? 'Sample'
  }
  if (schemaField.type === 'number') return 0
  if (schemaField.type === 'boolean') return false
  if (schemaField.type === 'date') return fixtureDate
  if (schemaField.type === 'datetime') return createdAt
  if (schemaField.type === 'string[]' || schemaField.type === 'id[]' || isRowFieldType(schemaField.type)) return []
  if (schemaField.type === 'table') return {}
  return undefined
}

/** A schema-valid record of `kind`. Default-valued fields are present so a writer test can see them. */
export function recordFixture<K extends ObjectKind>(kind: K, patch: Partial<ObjectKindRecordMap[K]> = {}): ObjectKindRecordMap[K] {
  const schema = objectSchemas[kind]
  const record: Record<string, unknown> = {}
  for (const schemaField of schema.fields) {
    if (Object.prototype.hasOwnProperty.call(patch, schemaField.key)) continue
    const sample = sampleValue(kind, schema, schemaField)
    if (sample !== undefined) record[schemaField.key] = sample
  }
  return { ...record, ...patch } as unknown as ObjectKindRecordMap[K]
}

export function personRecord(patch: Partial<PersonRecord> = {}): PersonRecord {
  return recordFixture('person', patch)
}

export function projectRecord(patch: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordFixture('project', patch)
}

export function taskRecord(patch: Partial<TaskRecord> = {}): TaskRecord {
  return recordFixture('task', patch)
}

export function noteRecord(patch: Partial<NoteRecord> = {}): NoteRecord {
  return recordFixture('note', patch)
}

export function transcriptRecord(patch: Partial<TranscriptRecord> = {}): TranscriptRecord {
  return recordFixture('transcript', patch)
}

export function paperRecord(patch: Partial<PaperRecord> = {}): PaperRecord {
  return recordFixture('paper', patch)
}

export function sourceRecord(patch: Partial<SourceRecord> = {}): SourceRecord {
  return recordFixture('source', patch)
}

export function routineRecord(patch: Partial<ObjectKindRecordMap['routine']> = {}): ObjectKindRecordMap['routine'] {
  return recordFixture('routine', patch)
}

export function reportRecord(patch: Partial<ObjectKindRecordMap['report']> = {}): ObjectKindRecordMap['report'] {
  return recordFixture('report', patch)
}

export function studyRecord(patch: Partial<ObjectKindRecordMap['study']> = {}): ObjectKindRecordMap['study'] {
  return recordFixture('study', patch)
}

export function teamRecord(patch: Partial<ObjectKindRecordMap['team']> = {}): ObjectKindRecordMap['team'] {
  return recordFixture('team', patch)
}

function testPerson(overrides: Partial<PersonRecord> = {}): PersonRecord {
  const firstName = overrides.firstName ?? 'Alex'
  const lastName = overrides.lastName ?? 'Example'
  return {
    id: overrides.id ?? 'person_alex',
    firstName,
    lastName,
    favorite: overrides.favorite ?? false,
    pinned: overrides.pinned ?? false,
    archived: overrides.archived ?? false,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function testProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordWithDefaults('project', {
    id: overrides.id ?? 'project_sample',
    name: overrides.name ?? 'Sample Project',
    description: overrides.description ?? '',
    favorite: overrides.favorite ?? false,
    pinned: overrides.pinned ?? false,
    archived: overrides.archived ?? false,
    members: overrides.members ?? [],
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
    ...overrides,
  })
}

export function taskRecordFixture(patch: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_1',
    name: 'Task',
    status: 'open',
    assignees: [],
    sequence: 0,
    dueDate: '2026-07-01',
    urgent: false,
    createdAt,
    updatedAt,
    pinned: false,
    archived: false,
    ...patch,
  })
}

export function noteRecordFixture(patch: Partial<NoteRecord> = {}): NoteRecord {
  return recordWithDefaults('note', {
    id: 'note_1',
    body: 'Note',
    people: [],
    sequence: 0,
    createdAt,
    updatedAt,
    pinned: false,
    archived: false,
    ...patch,
  })
}

export function projectRecordFixture(patch: Partial<ProjectRecord> = {}): ProjectRecord {
  return testProject({
    id: 'project_alpha',
    name: 'Project',
    members: [],
    createdAt,
    updatedAt,
    pinned: false,
    ...patch,
  })
}

export function personRecordFixture(patch: Partial<PersonRecord> = {}): PersonRecord {
  return testPerson({
    id: 'person_riley',
    firstName: 'Riley',
    lastName: 'Tan',
    createdAt,
    updatedAt,
    pinned: false,
    ...patch,
  })
}

export function transcriptRecordFixture(patch: Partial<TranscriptRecord> = {}): TranscriptRecord {
  return {
    id: 'transcript_alpha',
    name: 'Transcript',
    date: '2026-06-10',
    participants: [],
    transcript: 'Transcript body',
    taskSuggestions: [],
    createdAt,
    updatedAt,
    pinned: false,
    archived: false,
    ...patch,
  }
}

export function sourceRecordFixture(patch: Partial<SourceRecord> = {}): SourceRecord {
  return recordWithDefaults('source', {
    id: 'source_alpha',
    name: 'Source',
    mediaType: 'web',
    uri: 'https://example.test',
    createdAt,
    updatedAt,
    pinned: false,
    archived: false,
    ...patch,
  })
}

export function paperRecordFixture(patch: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_alpha',
    name: 'Paper',
    date: '2026-06-10',
    participants: [],
    rows: [],
    createdAt,
    updatedAt,
    pinned: false,
    archived: false,
    ...patch,
  })
}

/** A promise whose resolve and reject the test holds. Replaces the copied `deferred()` helpers. */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((next, fail) => {
    resolve = next
    reject = fail
  })
  return { promise, resolve, reject }
}

export function okReport(): ObjectMutationReport {
  return okObjectMutationReport()
}

export function failedReport(
  message: string,
  overrides: Partial<{ kind: ObjectKind; objectId: string; operation: ObjectMutationOperation; path: string; code: string }> = {},
  defaults: { kind: ObjectKind; objectId: string; source?: ObjectMutationSource; operation?: ObjectMutationOperation },
): ObjectMutationReport {
  return failedObjectMutationReport({
    message,
    kind: overrides.kind ?? defaults.kind,
    objectId: overrides.objectId ?? defaults.objectId,
    source: defaults.source ?? 'orchestrator',
    operation: overrides.operation ?? defaults.operation,
    path: overrides.path,
    ...(overrides.code ? { code: overrides.code } : {}),
  })
}

export function quickEntryFailedReport(message: string): ObjectMutationReport {
  return {
    ok: false,
    entries: [],
    pending: [],
    succeeded: [],
    failed: [{
      id: 'failed',
      generation: 1,
      kind: 'task',
      objectId: 'task_failed',
      operation: 'save',
      source: 'quick-entry',
      state: 'failed',
      error: { source: 'quick-entry', message },
    }],
    rolledBack: [],
    unreconciledObjectIds: ['task_failed'],
  }
}

export function taskSnoozeFailedReport(objectId: string): ObjectMutationReport {
  return {
    ok: false,
    entries: [],
    pending: [],
    succeeded: [],
    failed: [{
      id: 'mutation_1',
      generation: 1,
      kind: 'task',
      objectId,
      operation: 'save',
      source: 'orchestrator',
      state: 'failed',
      error: {
        kind: 'task',
        objectId,
        source: 'orchestrator',
        message: 'write failed',
      },
    }],
    rolledBack: [],
    unreconciledObjectIds: [objectId],
  }
}

export function trackerPersonFailedReport(path: string, message: string): ObjectMutationReport {
  const entry = {
    id: 'x',
    generation: 1,
    kind: 'person' as const,
    objectId: 'x',
    operation: 'save' as const,
    source: 'orchestrator' as const,
    state: 'failed' as const,
    path,
    error: { path, message, source: 'orchestrator' as const },
  }
  return { ...makeEmptyObjectMutationReport(), ok: false, entries: [entry], failed: [entry] }
}

export function dragDropFailedReport(message: string, objectId: string, kind: ObjectKind = 'task'): ObjectMutationReport {
  return {
    ok: false,
    entries: [],
    pending: [],
    succeeded: [],
    failed: [{
      id: 'mutation_1',
      generation: 1,
      kind,
      objectId,
      operation: 'save',
      source: 'drag-drop',
      state: 'failed',
      error: {
        kind,
        objectId,
        source: 'drag-drop',
        message,
      },
    }],
    rolledBack: [],
    unreconciledObjectIds: [objectId],
  }
}

export function renameSaveFailedReport(message: string, kind: ObjectKind, objectId: string, path: string): ObjectMutationReport {
  const entry = {
    id: `${kind}:${objectId}:failed`,
    generation: 1,
    kind,
    objectId,
    operation: 'save' as const,
    source: 'orchestrator' as const,
    state: 'failed' as const,
    path,
    error: { path, message, source: 'orchestrator' as const },
  }
  return {
    ok: false,
    entries: [entry],
    pending: [],
    succeeded: [],
    failed: [entry],
    rolledBack: [],
    unreconciledObjectIds: [objectId],
  }
}

/** The vault-session prop test's task row: seededTask's fields, without a project or an empty due date. */
export function seededTaskRecord(id: string, fields: { name: string; pinned: boolean; urgent: boolean; dueDate: string; createdAt: string; updatedAt: string }): TaskRecord {
  const task = recordWithDefaults('task', {
    id,
    name: fields.name,
    status: 'open' as const,
    assignees: [] as string[],
    dueDate: fields.dueDate || undefined,
    urgent: fields.urgent,
    pinned: fields.pinned,
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
  })
  if (!fields.dueDate) delete task.dueDate
  return task
}
