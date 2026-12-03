import { useCallback, useRef, useState } from 'react'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import type { PackConcept } from '../domain/packTypes.ts'
import type { QuickCheckAnswer } from '../components/QuickCheckSheet'
import { useLearnActions } from './useLearnActions'

export interface QuickCheckPending {
  concept: PackConcept
}

/**
 * Owns the quick check for one Concept view mount point (design §6, PLAN.md §4.4). The learner
 * starts it deliberately with the concept's "Quiz me" button — navigation never interrupts them —
 * and finishing it grades the answers, creates the concept's cards and marks it done. Shared by the
 * Learn utility panel and the `study` object panel, which both render `ConceptView`.
 */
export function useQuickCheckFlow() {
  const [pending, setPending] = useState<QuickCheckPending | null>(null)
  const { cardApplyReview } = useRecordActions()
  const { ensureCardsForConcept, studyMarkDone } = useLearnActions()
  // Finishing is several vault writes in turn (seconds on a loaded machine). A press while they run must not run
  // them again: every card would be reviewed twice. The ref stops it before the next render disables the button.
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const start = useCallback((concept: PackConcept) => setPending({ concept }), [])

  const cancel = useCallback(() => setPending(null), [])

  const complete = useCallback(
    async (answers: readonly QuickCheckAnswer[]) => {
      if (!pending || savingRef.current) return
      savingRef.current = true
      setSaving(true)
      try {
        const { concept } = pending
        const cards = await ensureCardsForConcept(concept)
        for (const answer of answers) {
          const card = cards.find((item) => item.learnRef === answer.learnRef)
          if (card) await cardApplyReview(card.id, answer.grade)
        }
        await studyMarkDone(concept.id)
        setPending(null)
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [pending, ensureCardsForConcept, cardApplyReview, studyMarkDone],
  )

  return { pending, saving, start, cancel, complete }
}
