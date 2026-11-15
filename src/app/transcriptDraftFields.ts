import { formatTaskSuggestions } from '../eval/taskSuggestionParsing'
import type { TranscriptRecord } from '../domain/types'

/**
 * The transcript panel's draft fields for a record: its project, task and participants
 * as ids (KIND-3: the fields show each id's current label) and its task suggestions as
 * text. Transcript-owned (KIND-2: declared under the transcript descriptor's
 * `[handWritten] modules`).
 */
export function transcriptDraftFields(record: TranscriptRecord): Record<string, unknown> {
  return {
    name: record.name,
    date: record.date,
    projectId: record.projectId ?? '',
    taskId: record.taskId ?? '',
    participants: [...record.participants],
    transcript: record.transcript,
    taskSuggestions: formatTaskSuggestions(record.taskSuggestions),
  }
}
