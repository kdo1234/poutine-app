import { datedReferenceLabel, transcriptTimestamp } from '../domain/references'
import type { ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import { inboxKnownReference, knownReferencesFrom, objectReferenceResolutionFor, type ObjectReferenceResolutionSource } from './objectReferenceResolution'

/**
 * List-row, list-filter and select labels for referenced projects, tasks and
 * transcripts. The one label owner is the whole-vault reference resolution
 * (`objectReferenceResolutionFor(index).forKind(kind)`, READ-1/KIND-2); the
 * loaded records passed here only answer first, so an unsaved name shows at
 * once. An id no object has comes back unchanged.
 */

export function listProjectReferenceLabelResolver(index: ObjectReferenceResolutionSource, projectRecords: readonly ProjectRecord[] = []) {
  const projects = objectReferenceResolutionFor(index).forKind('project', [inboxKnownReference, ...knownReferencesFrom(projectRecords, (project) => project.name)])
  return (id: string) => projects.labelFor(id)
}

export function listTaskReferenceLabelResolver(index: ObjectReferenceResolutionSource, tasks: readonly TaskRecord[] = []) {
  const resolver = objectReferenceResolutionFor(index).forKind('task', knownReferencesFrom(tasks, (task) => task.name))
  return (id: string) => resolver.labelFor(id)
}

export function listTranscriptReferenceLabelResolver(index: ObjectReferenceResolutionSource, transcripts: readonly TranscriptRecord[] = []) {
  const resolver = objectReferenceResolutionFor(index).forKind('transcript', knownReferencesFrom(transcripts, (record) => datedReferenceLabel(record.date || transcriptTimestamp(record), record.name)))
  return (id: string) => resolver.labelFor(id)
}
