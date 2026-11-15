import type { KindRecords } from '../domain/workspaceObjects'
import type { ObjectReferenceResolverInput } from '../domain/objectReferences'
import type { NoteRecord, TaskRecord } from '../domain/types'

export type ObjectReferenceRecordsInput = {
  records: Partial<Pick<KindRecords, 'person' | 'project' | 'transcript' | 'paper' | 'source'>>
  tasks?: readonly TaskRecord[]
  notes?: readonly NoteRecord[]
  chats?: ObjectReferenceResolverInput['chats']
}

export function objectReferenceResolverInput(input: ObjectReferenceRecordsInput): ObjectReferenceResolverInput {
  return {
    people: input.records.person,
    projects: input.records.project,
    tasks: input.tasks,
    notes: input.notes,
    transcripts: input.records.transcript,
    papers: input.records.paper,
    sources: input.records.source,
    chats: input.chats,
  }
}
