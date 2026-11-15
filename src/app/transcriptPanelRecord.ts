import { referenceDraftValueId, referenceListDraftIds } from '../domain/referenceDraft'
import { parseTaskSuggestionDraft } from '../eval/taskSuggestionParsing'
import type { TranscriptRecord } from '../domain/types'
import { localDateKey } from './uiText'
import { nowDate } from '../domain/dateKeys'

/** What a transcript record is built from: the loaded one and the panel's drafts. */
export type TranscriptRecordContext = {
  lookup: (id: string) => TranscriptRecord | undefined
  draftField: (key: string, field: string, fallback: unknown) => unknown
  hasDraft: (key: string, field: string) => boolean
}

/** The loaded transcript, else one built from its drafts once it has a date draft, else null. */
export function transcriptRecordForId(id: string, ctx: TranscriptRecordContext): TranscriptRecord | null {
  const { draftField, hasDraft } = ctx
  const existing = ctx.lookup(id)
  if (existing) return existing
  if (!hasDraft(id, 'date')) return null
  const now = nowDate().toISOString()
  return {
    id,
    name: draftField(id, 'name', '') as string,
    date: (draftField(id, 'date', '') as string) || localDateKey(),
    participants: referenceListDraftIds(draftField(id, 'participants', []), 'person'),
    transcript: draftField(id, 'transcript', '') as string,
    taskSuggestions: parseTaskSuggestionDraft(draftField(id, 'taskSuggestions', '') as string),
    createdAt: now,
    updatedAt: now,
    pinned: false,
    archived: false,
  }
}

/** A transcript panel's record: loaded, else built from drafts, else a blank with the id. */
export function transcriptRecordForPanel(id: string, ctx: TranscriptRecordContext): TranscriptRecord {
  const { draftField } = ctx
  const record = transcriptRecordForId(id, ctx)
  if (record) return record
  const now = nowDate()
  const nowIso = now.toISOString()
  return {
    id,
    name: draftField(id, 'name', '') as string,
    date: (draftField(id, 'date', '') as string) || localDateKey(now),
    projectId: referenceDraftValueId(draftField(id, 'projectId', ''), 'project') || undefined,
    taskId: referenceDraftValueId(draftField(id, 'taskId', ''), 'task') || undefined,
    participants: referenceListDraftIds(draftField(id, 'participants', []), 'person'),
    transcript: draftField(id, 'transcript', '') as string,
    taskSuggestions: parseTaskSuggestionDraft(draftField(id, 'taskSuggestions', '') as string),
    createdAt: nowIso,
    updatedAt: nowIso,
    pinned: false,
    archived: false,
  }
}
