import type { TranscriptRecord, TranscriptTaskSuggestion } from '../domain/types'
import {
  formatTaskSuggestions, parseTaskSuggestionDraft,
  replaceTaskSuggestionAt, resolveTaskSuggestionAt,
} from '../eval/taskSuggestionParsing'

interface Deps {
  draftField: (id: string, field: string, fallback?: unknown) => unknown
  patchDraft: (id: string, field: string, value: unknown) => void
  markObjectFieldTouched: (objectKey: string, field: string) => void
  transcriptDraftSave: (record: TranscriptRecord, patch: Partial<TranscriptRecord>) => unknown
}

/**
 * Wave 11: bundles taskSuggestionDraftText + update/removeTranscriptTaskSuggestion.
 * AppShell only needs to pass the four shared deps once.
 */
export function makeTranscriptTaskSuggestionActions(deps: Deps) {
  function taskSuggestionDraftText(record: TranscriptRecord) {
    return deps.draftField(
      record.id, 'taskSuggestions', formatTaskSuggestions(record.taskSuggestions),
    ) as string
  }

  function updateTranscriptTaskSuggestion(
    record: TranscriptRecord, index: number, suggestion: TranscriptTaskSuggestion,
  ) {
    deps.markObjectFieldTouched(`transcript:${record.id}`, 'taskSuggestions')
    deps.patchDraft(record.id, 'taskSuggestions', replaceTaskSuggestionAt(taskSuggestionDraftText(record), index, suggestion))
  }

  function removeTranscriptTaskSuggestion(
    record: TranscriptRecord, index: number, options: { persist?: boolean } = {},
  ) {
    // Dismissed, not deleted: a later extraction must not offer it again.
    const nextText = resolveTaskSuggestionAt(taskSuggestionDraftText(record), index, 'dismissed')
    const nextSuggestions = parseTaskSuggestionDraft(nextText)
    deps.markObjectFieldTouched(`transcript:${record.id}`, 'taskSuggestions')
    deps.patchDraft(record.id, 'taskSuggestions', nextText)
    if (options.persist) deps.transcriptDraftSave(record, { taskSuggestions: nextSuggestions })
  }

  return { taskSuggestionDraftText, updateTranscriptTaskSuggestion, removeTranscriptTaskSuggestion }
}
