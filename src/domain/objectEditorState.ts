import { teamRecordFieldErrors } from './teamValidation'
import type { TeamRecord, CardRecord, ObjectKind, SourceRecord, NoteRecord, PaperRecord, PersonRecord, ProjectRecord, ReportRecord, RoutineRecord, TaskRecord, TranscriptRecord } from './types'
import { parentAssignmentBlocked, type ObjectReferenceResolution } from './referenceResolution'
import { nonIdReferenceListEntries, referenceDraftValueId, referenceListDraftIds, unresolvedReferenceText } from './referenceDraft'
import { isPoutineId } from './ids'
import type { ProjectNameAvailability } from './projectNameAvailability'
import { schemaKindDraftFieldKeys } from './objectCreation'
import { baseDraftFieldsFromSaveFields, numberDraftValue, saveFieldDraftsChanged, saveFieldsOfKind } from './kindDraftFields'
import { objectSchemas, parseRfc3339DateTime, requiredFieldsHaveValues } from './objectSchemas'
import { isValidCronExpression } from './cron'
import { personNameFromParts } from './personName'
import { scalarText } from './scalarText'
import { normalizedTags } from './taskNoteTags'
import { validateTaskRecurrence } from './taskRecurrence'
import { nowDate } from './dateKeys'

export type ObjectEditorState = {
  dirty: boolean
  valid: boolean
  dirtyDraftBaseChanged?: boolean
}

export type TaskEditorDraft = {
  name: string
  status: TaskRecord['status']
  assignees: string[]
  /** Owning teams; absent when the task has none (see taskTeamAssignment.ts). */
  assigneeTeams?: string[]
  /** Lower-case tags; absent when the task has none. */
  tags?: string[]
  dueDate: string
  urgent: boolean
  projectId: string
  parentTaskId: string
  transcriptId: string
  completedAt: string
  /** The repeat rule ('' = does not repeat). */
  recurrence: string
}

export function taskToEditorDraft(task: TaskRecord): TaskEditorDraft {
  return baseDraftFieldsFromSaveFields(saveFieldsOfKind('task'), task) as TaskEditorDraft
}

type DraftField = <T>(objectKey: string, field: string, fallback: T) => T

export interface TaskEditorStateDeps {
  taskRecords: { id: string }[]
  /** Whole-vault parent cycle checks. */
  references: ObjectReferenceResolution
  objectFieldDrafts: Record<string, Record<string, unknown>>
  taskEditorDraft: (task: TaskRecord) => TaskEditorDraft
  draftField: DraftField
}

/** The ids a task draft holds (KIND-3), and whether a reference field holds unpicked text. */
function taskDraftReferences(draft: Pick<TaskEditorDraft, 'projectId' | 'parentTaskId' | 'transcriptId'>) {
  return {
    projectId: referenceDraftValueId(draft.projectId, 'project'),
    parentTaskId: referenceDraftValueId(draft.parentTaskId, 'task'),
    transcriptId: referenceDraftValueId(draft.transcriptId, 'transcript'),
    unresolved: Boolean(unresolvedReferenceText(draft.projectId, 'project') || unresolvedReferenceText(draft.parentTaskId, 'task')
      || unresolvedReferenceText(draft.transcriptId, 'transcript')),
  }
}

export function taskEditorState(task: TaskRecord, deps: TaskEditorStateDeps): ObjectEditorState {
  const { taskRecords, references, objectFieldDrafts } = deps
  const draft = deps.taskEditorDraft(task)
  const drafted = taskDraftReferences(draft)
  const assigneesValid = draft.assignees.every((assignee) => isPoutineId(assignee, 'person'))
    && (draft.assigneeTeams ?? []).every((teamId) => isPoutineId(teamId, 'team'))
    && !scalarText(objectFieldDrafts[task.id]?.assigneeInput).trim()
    && !scalarText(objectFieldDrafts[task.id]?.assigneeTeamsInput).trim()
  // An untouched parent stays valid while the read model can't confirm it (STORE-4).
  const parentTaskValid = !drafted.parentTaskId || drafted.parentTaskId === (task.parentTaskId ?? '').trim()
    || !parentAssignmentBlocked(references.parentCheck('task', task.id, drafted.parentTaskId))
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.task, {
    id: task.id,
    name: draft.name,
    status: draft.status,
    urgent: draft.urgent,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  })
  const base = taskToEditorDraft(task)
  // An untouched rule stays valid even when the app can't read it (STORE-4); a typed one is held back until it reads.
  const recurrenceValid = draft.recurrence === base.recurrence || !validateTaskRecurrence(draft.recurrence)
  const valid = hasRequiredValues && assigneesValid && !drafted.unresolved && parentTaskValid && recurrenceValid
  const dirty = saveFieldDraftsChanged(saveFieldsOfKind('task'), task, deps.draftField, task.id)
    || Boolean(objectFieldDrafts[task.id] && !taskRecords.some((record) => record.id === task.id))
  return { dirty, valid }
}

export interface NoteEditorStateDeps {
  noteRecords: { id: string }[]
  draftField: DraftField
}

/** The ids a note's draft holds (KIND-3), and whether any reference field holds unpicked text. */
export function noteDraftReferences(note: NoteRecord, draftField: DraftField) {
  const taskDraft = draftField(note.id, 'taskId', note.taskId ?? '')
  const projectDraft = draftField(note.id, 'projectId', note.projectId ?? '')
  const transcriptDraft = draftField(note.id, 'transcriptId', note.transcriptId ?? '')
  const peopleDraft = draftField<unknown>(note.id, 'people', note.people)
  return {
    taskId: referenceDraftValueId(taskDraft, 'task'),
    projectId: referenceDraftValueId(projectDraft, 'project'),
    transcriptId: referenceDraftValueId(transcriptDraft, 'transcript'),
    people: referenceListDraftIds(peopleDraft, 'person'),
    unresolved: Boolean(unresolvedReferenceText(taskDraft, 'task') || unresolvedReferenceText(projectDraft, 'project')
      || unresolvedReferenceText(transcriptDraft, 'transcript') || draftField(note.id, 'peopleInput', '').trim()
      || nonIdReferenceListEntries(peopleDraft, 'person').length),
  }
}

/** A note's drafted tags (lower case; the panel's tag set writes the `tags` draft field). */
export function noteDraftTags(note: NoteRecord, draftField: DraftField): string[] {
  return normalizedTags(draftField<unknown[]>(note.id, 'tags', note.tags ?? []))
}

export function noteEditorState(note: NoteRecord, deps: NoteEditorStateDeps): ObjectEditorState {
  const { noteRecords, draftField } = deps
  const exists = noteRecords.some((record) => record.id === note.id)
  const drafted = noteDraftReferences(note, draftField)
  return {
    dirty: !exists || drafted.unresolved || saveFieldDraftsChanged(saveFieldsOfKind('note'), note, draftField, note.id),
    valid: !drafted.unresolved,
  }
}

export interface PersonEditorStateDeps {
  personRecords: PersonRecord[]
  draftField: DraftField
}

/** Editor state of the person panel for `personId` (drafts are keyed by id,
 *  so same-name people never share them). */
export function personEditorState(personId: string, deps: PersonEditorStateDeps): ObjectEditorState {
  const { personRecords, draftField } = deps
  const key = personId
  const existing = personId ? personRecords.find((person) => person.id === personId) : undefined
  const firstName = draftField(key, 'firstName', existing?.firstName ?? '')
  const lastName = draftField(key, 'lastName', existing?.lastName ?? '')
  const favorite = draftField(key, 'favorite', existing?.favorite ?? false) === true
  const trimmed = personNameFromParts(firstName, lastName)
  // Ids are minted on save and same-name people are allowed, so neither the
  // id nor a duplicate name gates validity.
  const generatedId = existing?.id ?? (trimmed ? 'person_new' : '')
  const dirty = !existing || saveFieldDraftsChanged(saveFieldsOfKind('person'), existing, draftField, personId)
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.person, {
    id: generatedId,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    favorite,
    createdAt: existing?.createdAt ?? nowDate().toISOString(),
    updatedAt: existing?.updatedAt ?? nowDate().toISOString(),
  })
  return { dirty, valid: hasRequiredValues && Boolean(generatedId) }
}

export interface ProjectEditorStateDeps {
  /** Loaded projects: only the open panel's own record is looked up here. */
  projectRecords: ProjectRecord[]
  references: ObjectReferenceResolution
  /** Whole-vault duplicate-name check; anything but `available` is invalid. */
  projectNameAvailability: ProjectNameAvailability
  draftField: DraftField
  projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[]
}

/** Editor state of the project panel for `projectId`: the saved project's id, or the
 *  provisional id of an unsaved "New project" panel (its draft key, APP-2). */
export function projectEditorState(projectId: string, deps: ProjectEditorStateDeps): ObjectEditorState {
  const { projectRecords, references, draftField } = deps
  const existing = projectId ? projectRecords.find((project) => project.id === projectId) : undefined
  const currentName = existing?.name ?? ''
  const key = projectId
  const draft = draftField(key, 'name', currentName)
  const favorite = draftField(key, 'favorite', existing?.favorite ?? false) === true
  const trimmed = draft.trim()
  const generatedId = existing?.id ?? projectId
  const duplicate = deps.projectNameAvailability(trimmed, { selfId: existing?.id, selfName: currentName }) !== 'available'
  const participants = deps.projectParticipantIdsFor(key, existing)
  // Owner and parent drafts hold ids (KIND-3); unpicked text is unresolved.
  const ownerDraft = draftField(key, 'ownerId', existing?.ownerId ?? '')
  const ownerId = referenceDraftValueId(ownerDraft, 'person')
  const parentDraft = draftField(key, 'parentProjectId', existing?.parentProjectId ?? '')
  const parentId = referenceDraftValueId(parentDraft, 'project')
  const unresolved = Boolean(unresolvedReferenceText(ownerDraft, 'person') || unresolvedReferenceText(parentDraft, 'project')
    || scalarText(draftField<unknown>(key, 'participantInput', '')).trim())
  const parentUnchanged = Boolean(parentId) && parentId === (existing?.parentProjectId ?? '')
  // By id: another project with the same name is a valid parent (a name never identifies this one).
  const parentIsSelf = Boolean(parentId) && parentId === generatedId
  const parentBlocked = Boolean(parentId && generatedId) && !parentUnchanged && parentAssignmentBlocked(references.parentCheck('project', generatedId, parentId))
  const parentValid = !parentId || (!parentIsSelf && !parentBlocked)
  const dirty = !existing || unresolved || saveFieldDraftsChanged(saveFieldsOfKind('project'), existing, draftField, projectId)
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.project, {
    id: generatedId,
    name: trimmed,
    favorite,
    ownerId,
    members: participants,
    createdAt: existing?.createdAt ?? nowDate().toISOString(),
    updatedAt: existing?.updatedAt ?? nowDate().toISOString(),
  })
  return { dirty, valid: hasRequiredValues && Boolean(generatedId) && !duplicate && parentValid && !unresolved }
}

export interface TranscriptEditorStateDeps {
  transcriptRecords: TranscriptRecord[]
  draftField: DraftField
  transcriptProjectDraftValue: (record: TranscriptRecord) => string
  transcriptTaskDraftValue: (record: TranscriptRecord) => string
}

export function transcriptEditorState(record: TranscriptRecord, deps: TranscriptEditorStateDeps): ObjectEditorState {
  const { transcriptRecords, draftField } = deps
  const exists = transcriptRecords.some((item) => item.id === record.id)
  const date = draftField(record.id, 'date', record.date)
  const projectDraft = deps.transcriptProjectDraftValue(record)
  const taskDraft = deps.transcriptTaskDraftValue(record)
  const participantsDraft = draftField<unknown>(record.id, 'participants', record.participants)
  const unresolved = Boolean(unresolvedReferenceText(projectDraft, 'project') || unresolvedReferenceText(taskDraft, 'task')
    || nonIdReferenceListEntries(participantsDraft, 'person').length || scalarText(draftField<unknown>(record.id, 'participantInput', '')).trim())
  const dirty = !exists || unresolved || saveFieldDraftsChanged(saveFieldsOfKind('transcript'), record, draftField, record.id)
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.transcript, {
    id: record.id,
    date,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  })
  return { dirty, valid: hasRequiredValues && !unresolved }
}

export interface PaperEditorStateDeps {
  paperRecords: PaperRecord[]
  draftField: DraftField
}

export function paperEditorState(record: PaperRecord, deps: PaperEditorStateDeps): ObjectEditorState {
  const exists = deps.paperRecords.some((item) => item.id === record.id)
  const name = deps.draftField(record.id, 'name', record.name)
  const date = deps.draftField(record.id, 'date', record.date ?? '')
  const projectDraft = deps.draftField(record.id, 'projectId', record.projectId ?? '')
  const projectId = referenceDraftValueId(projectDraft, 'project')
  const projectValid = !unresolvedReferenceText(projectDraft, 'project')
  // Layout is a panel field too: a layout-only change must be saved (the
  // native editor's save guard compares against the TOML layout).
  const dirty = !exists || !projectValid || saveFieldDraftsChanged(saveFieldsOfKind('paper'), record, deps.draftField, record.id)
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.paper, {
    id: record.id,
    date,
    name,
    projectId,
    participants: record.participants,
    rows: record.rows,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  })
  return { dirty, valid: hasRequiredValues && projectValid }
}

export interface RoutineEditorStateDeps {
  routineRecords: RoutineRecord[]
  draftField: DraftField
}

export function routineEditorState(record: RoutineRecord, deps: RoutineEditorStateDeps): ObjectEditorState {
  const exists = deps.routineRecords.some((item) => item.id === record.id)
  const name = deps.draftField(record.id, 'name', record.name)
  const cron = deps.draftField(record.id, 'cron', record.cron)
  // Every editable field counts, so a model/provider/action-only edit saves too.
  const dirty = !exists || saveFieldDraftsChanged(saveFieldsOfKind('routine'), record, deps.draftField, record.id)
  const valid = Boolean(scalarText(name).trim()) && isValidCronExpression(scalarText(cron))
  return { dirty, valid }
}

export interface ReportEditorStateDeps {
  reportRecords: ReportRecord[]
  draftField: DraftField
}

export function reportEditorState(record: ReportRecord, deps: ReportEditorStateDeps): ObjectEditorState {
  const exists = deps.reportRecords.some((item) => item.id === record.id)
  const dirty = !exists || saveFieldDraftsChanged(saveFieldsOfKind('report'), record, deps.draftField, record.id)
  return { dirty, valid: true }
}

/**
 * Generic editor state for schema-driven kinds: dirty when any editable
 * field draft differs from the saved record (or the record is unsaved),
 * valid when the schema display field has a non-blank value.
 * Schema-driven kinds delegate here.
 */
export function schemaKindEditorState(
  kind: ObjectKind,
  record: { id: string },
  records: ReadonlyArray<{ id: string }>,
  draftField: DraftField,
): ObjectEditorState {
  const fields = record as unknown as Record<string, unknown>
  const exists = records.some((item) => item.id === record.id)
  const dirty = !exists || saveFieldDraftsChanged(saveFieldsOfKind(kind), record, draftField, record.id)
  const displayValue = draftField(record.id, objectSchemas[kind].displayField, fields[objectSchemas[kind].displayField])
  // A reference field's picker text (`<field>Input`) that was never picked is unresolved: it blocks the save (KIND-3).
  const unresolvedPickerText = objectSchemas[kind].fields.some((field) => field.references
    && scalarText(draftField<unknown>(record.id, `${field.key}Input`, '')).trim())
  // A number or date-time draft the save could not write blocks it here (lens-data 11, 12).
  const draftKeys = new Set(schemaKindDraftFieldKeys(kind))
  const unsavableDraft = objectSchemas[kind].fields.some((field) => {
    if (!draftKeys.has(field.key)) return false
    if (field.type === 'number') return numberDraftValue(draftField<unknown>(record.id, field.key, undefined)) === 'invalid'
    if (field.type !== 'datetime') return false
    const value = draftField<unknown>(record.id, field.key, undefined)
    return typeof value === 'string' && value.trim() !== '' && parseRfc3339DateTime(value.trim()) === null
  })
  return {
    dirty: dirty || unresolvedPickerText,
    valid: Boolean(scalarText(displayValue).trim()) && !unresolvedPickerText && !unsavableDraft,
  }
}

export interface TeamEditorStateDeps {
  teamRecords: TeamRecord[]
  draftField: DraftField
  /** The read model's whole team graph. Null while it has not arrived (a sub-team edit waits);
   *  omitted when the caller has no read model (loaded teams only). */
  teamGraphEdges?: readonly { readonly teamId: string; readonly subteamId: string }[] | null
}

export function teamEditorState(record: TeamRecord, deps: TeamEditorStateDeps): ObjectEditorState {
  const state = schemaKindEditorState('team', record, deps.teamRecords, deps.draftField)
  const recordErrors = teamRecordFieldErrors(record, deps.teamRecords, deps.draftField, deps.teamGraphEdges)
  return { ...state, valid: state.valid && Object.keys(recordErrors).length === 0 }
}

export interface CardEditorStateDeps {
  cardRecords: CardRecord[]
  draftField: DraftField
}

export function cardEditorState(record: CardRecord, deps: CardEditorStateDeps): ObjectEditorState {
  const exists = deps.cardRecords.some((item) => item.id === record.id)
  const front = deps.draftField(record.id, 'front', record.front)
  const dirty = !exists || saveFieldDraftsChanged(saveFieldsOfKind('card'), record, deps.draftField, record.id)
  return { dirty, valid: Boolean(String(front).trim()) }
}

export interface SourceEditorStateDeps {
  sourceRecords: SourceRecord[]
  draftField: DraftField
}

export function sourceEditorState(record: SourceRecord, deps: SourceEditorStateDeps): ObjectEditorState {
  const exists = deps.sourceRecords.some((item) => item.id === record.id)
  const name = deps.draftField(record.id, 'name', record.name)
  const mediaType = deps.draftField(record.id, 'mediaType', record.mediaType) as string
  const uri = deps.draftField(record.id, 'uri', record.uri)
  const projectDraft = deps.draftField(record.id, 'projectId', record.projectId ?? '')
  const projectId = referenceDraftValueId(projectDraft, 'project')
  const projectValid = !unresolvedReferenceText(projectDraft, 'project')
  const canonicalUri = deps.draftField(record.id, 'canonicalUri', record.canonicalUri ?? '')
  const dirty = !exists || !projectValid || saveFieldDraftsChanged(saveFieldsOfKind('source'), record, deps.draftField, record.id)
  const hasRequiredValues = requiredFieldsHaveValues(objectSchemas.source, {
    ...record,
    name,
    mediaType,
    uri,
    projectId,
    canonicalUri,
  })
  const valid = hasRequiredValues && projectValid && !objectSchemas.source.fields.some((field) => field.key === 'mediaType'
    && field.enumValues
    && !field.enumValues.includes(mediaType))
  return { dirty, valid }
}
