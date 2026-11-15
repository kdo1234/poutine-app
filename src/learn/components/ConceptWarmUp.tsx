import { useMemo, useState, type ReactNode } from 'react'
import { reportUiPromiseFailure } from '../../app/appNoticeStore'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { type ReviewGrade } from '../../domain/spacedRepetition'
import type { CardListRow } from '../../services/readModel'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import { learnCardTemplate, warmUpCardsForConcept } from '../domain/learnMemory.ts'
import { WarmUpStrip, type WarmUpCard } from './WarmUpStrip'
import { learnDayKey } from '../../domain/learnDayStart'

export interface ConceptWarmUpProps {
  pack: LearnPack
  concept: PackConcept
  /** Every Learn card row grouped by concept slug (`useLearnCardRowsBySlug`). */
  cardsBySlug: ReadonlyMap<string, readonly CardListRow[]>
}

/**
 * The warm-up for one concept page (PLAN.md §14.2 M3). Render it keyed by
 * the concept id and only while the concept isn't done. The pick is frozen
 * the first time it finds cards, so grading one (which moves its due date)
 * doesn't pull a different card in; graded cards leave the strip, and it
 * disappears once they're all graded or it's dismissed.
 */
export function ConceptWarmUp({ pack, concept, cardsBySlug }: ConceptWarmUpProps): ReactNode {
  const { cardApplyReview } = useRecordActions()
  const [dismissed, setDismissed] = useState(false)
  const [graded, setGraded] = useState<ReadonlySet<string>>(new Set())
  const [frozen, setFrozen] = useState<WarmUpCard[] | null>(null)

  const picked = useMemo<WarmUpCard[]>(() => {
    const byId = new Map(pack.concepts.map((item) => [item.id, item] as const))
    return warmUpCardsForConcept(pack.concepts, concept, cardsBySlug, learnDayKey()).map((row) => {
      const template = learnCardTemplate(pack, row)
      return {
        id: row.id,
        front: row.front,
        back: row.back,
        cardType: row.cardType,
        template: template.conceptCard,
        conceptTitle: template.concept?.title ?? byId.get(concept.id)?.title ?? '',
      }
    })
  }, [pack, concept, cardsBySlug])

  // Freeze the first non-empty pick (render-time state update, React's "adjust state on prop change" pattern).
  if (frozen === null && picked.length > 0) setFrozen(picked)
  const cards = (frozen ?? picked).filter((card) => !graded.has(card.id))

  if (dismissed || cards.length === 0) return null

  function grade(cardId: string, reviewGrade: ReviewGrade) {
    setGraded((current) => new Set([...current, cardId]))
    // By id: the review reads the card from its file (a read-model row leaves out its reviewLog).
    void cardApplyReview(cardId, reviewGrade).catch(reportUiPromiseFailure)
  }

  return <WarmUpStrip cards={cards} pack={pack} onGrade={grade} onDismiss={() => setDismissed(true)} />
}
