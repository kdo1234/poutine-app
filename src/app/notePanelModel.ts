import { emptyObjectReferenceIdSets } from '../domain/objectReferenceSets'
import { objectReferenceKindFromId } from '../domain/objectReferences'
import type { ObjectReferenceResolverInput } from '../domain/objectReferences'
import type { NoteRecord } from '../domain/types'
import { noteDraftReferences } from '../domain/objectEditorState'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { queryTranscriptReadModelRows } from './transcriptReadModelRows'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { queryPersonReadModelRows } from './personReadModelRows'
import { queryPaperReadModelRows } from './paperReadModelRows'
import { querySourceReadModelRows } from './sourceReadModelRows'
import { chatReferenceRecordsFromReadModelRows, queryChatReadModelRows } from './chatReadModelRows'
import { objectRecordsFromConfiguredReadModelRows } from './readModelListRows'
import { objectReferenceIdsInMarkdown } from './noteEmbeddedObjects'

export function noteEmbeddedObjectReferences(note: Pick<NoteRecord, 'body' | 'projectId' | 'taskId' | 'people' | 'transcriptId'>, deps: {
  readModel: ReadModelView | null | undefined
  today: string
}): ObjectReferenceResolverInput {
  const ids = embeddedReferenceIds(note)
  const people = [...ids.person].flatMap((id) => objectRecordsFromConfiguredReadModelRows('person', queryPersonReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    today: deps.today,
    limit: 1,
  }).rows))
  const projects = [...ids.project].flatMap((id) => objectRecordsFromConfiguredReadModelRows('project', queryProjectReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    today: deps.today,
    limit: 1,
  }).rows))
  const tasks = [...ids.task].flatMap((id) => objectRecordsFromConfiguredReadModelRows('task', queryTaskReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    today: deps.today,
    limit: 1,
  }).rows))
  const notes = [...ids.note].flatMap((id) => objectRecordsFromConfiguredReadModelRows('note', queryNoteReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    limit: 1,
  }).rows))
  const transcripts = [...ids.transcript].flatMap((id) => objectRecordsFromConfiguredReadModelRows('transcript', queryTranscriptReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    today: deps.today,
    limit: 1,
  }).rows))
  const papers = [...ids.paper].flatMap((id) => objectRecordsFromConfiguredReadModelRows('paper', queryPaperReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    today: deps.today,
    limit: 1,
  }).rows))
  const sources = [...ids.source].flatMap((id) => objectRecordsFromConfiguredReadModelRows('source', querySourceReadModelRows(deps.readModel, {
    extraFilters: { id, archive: 'withArchived' },
    limit: 1,
  }).rows))
  const chats = [...ids.chat].flatMap((id) => chatReferenceRecordsFromReadModelRows(queryChatReadModelRows(deps.readModel, {
    filters: { id, archive: 'withArchived' },
    limit: 1,
  }).rows))
  return {
    people,
    projects,
    tasks,
    notes,
    transcripts,
    papers,
    sources,
    chats,
  }
}

function embeddedReferenceIds(note: Pick<NoteRecord, 'body' | 'projectId' | 'taskId' | 'people' | 'transcriptId'>) {
  const ids = emptyObjectReferenceIdSets()
  for (const id of note.people ?? []) ids.person.add(id)
  if (note.projectId) ids.project.add(note.projectId)
  if (note.taskId) ids.task.add(note.taskId)
  if (note.transcriptId) ids.transcript.add(note.transcriptId)
  for (const id of objectReferenceIdsInMarkdown(note.body)) {
    const kind = objectReferenceKindFromId(id)
    if (kind && kind in ids) ids[kind as keyof typeof ids].add(id)
  }
  return ids
}

/**
 * The task and project a file attached in the note's editor is linked to: the ids the note's
 * draft holds now (KIND-3), so an attachment follows a task or project picked but not saved
 * yet; a cleared field or unpicked text links nothing.
 */
export function noteAttachmentLinks(note: NoteRecord, draftField: Parameters<typeof noteDraftReferences>[1]): { taskId?: string; projectId?: string } {
  const { taskId, projectId } = noteDraftReferences(note, draftField)
  return { taskId: taskId || undefined, projectId: projectId || undefined }
}
