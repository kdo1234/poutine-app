import { bodyTextLength, markdownBodyExcerpt } from '../domain/references'
import type { TaskRecord, TranscriptRecord } from '../domain/types'
import type { TaskListRow, TranscriptListRow } from '../services/readModel'

function readModelReference(id: string) {
  return { id, name: id, exists: true }
}

export function taskListRowFromRecord(task: TaskRecord): TaskListRow {
  return {
    kind: 'task',
    id: task.id,
    title: task.name,
    name: task.name,
    status: task.status,
    assignees: task.assignees.map(readModelReference),
    urgent: task.urgent,
    dueDate: task.dueDate ?? '',
    projectId: task.projectId,
    parentTaskId: task.parentTaskId,
    sequence: task.sequence ?? 0,
    transcriptId: task.transcriptId,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    path: `task/${task.id}.toml`,
    pinned: task.pinned ?? false,
    archived: task.archived ?? false,
    fields: {},
  }
}

export function transcriptListRowFromRecord(transcript: TranscriptRecord): TranscriptListRow {
  return {
    kind: 'transcript',
    id: transcript.id,
    title: transcript.name,
    name: transcript.name,
    date: transcript.date ?? '',
    projectId: transcript.projectId,
    taskId: transcript.taskId,
    participants: transcript.participants.map(readModelReference),
    excerpt: markdownBodyExcerpt(transcript.transcript),
    bodyLength: bodyTextLength(transcript.transcript),
    createdAt: transcript.createdAt,
    updatedAt: transcript.updatedAt,
    path: `transcript/${transcript.id}.toml`,
    pinned: transcript.pinned ?? false,
    archived: transcript.archived ?? false,
    fields: {},
  }
}

