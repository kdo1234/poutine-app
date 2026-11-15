import type { ObjectEditorState } from '../types'
import type { CardRecord } from '../../domain/types'
import type { KindSaveHooks } from './kindSaveHooks'
import { clearPendingCard, putPendingCard } from '../pendingCardDrafts'

export type CardSaveHookContext = { cardEditorState: (record: CardRecord) => ObjectEditorState }

export const cardSaveHooks = {
  isValid: (record, ctx) => ctx.cardEditorState(record).valid,
  // No back yet, nothing loaded: held in memory, no file (L4). The pending card keeps the record's other fields as they were.
  prepareSave: (saved, { existing, record }) => {
    if (!String(saved.back ?? '').trim() && record.cardType !== 'cloze' && !existing) {
      putPendingCard({ ...record, front: saved.front, back: saved.back })
      return false
    }
    clearPendingCard(record.id)
    return saved
  },
} satisfies KindSaveHooks<'card', CardSaveHookContext>
