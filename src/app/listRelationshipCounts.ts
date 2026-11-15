import { paperRelatedNoteIds, paperRelatedTaskIds } from '../domain/paperInk'
import type { PaperRecord } from '../domain/types'

export function listPaperRecordPreviewRelationshipCounts(record: Pick<PaperRecord, 'participants' | 'rows'>) {
  return {
    tasks: paperRelatedTaskIds(record).length,
    notes: paperRelatedNoteIds(record).length,
    participants: record.participants.length,
  }
}
