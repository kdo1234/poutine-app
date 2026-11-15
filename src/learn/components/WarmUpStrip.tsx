import { useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { ActionIconButton } from '../../components/ActionIconButton'
import { TextButton } from '../../components/TextButton'
import { reviewGradeLabels, reviewGrades, type ReviewGrade } from '../../domain/spacedRepetition'
import type { ConceptCard, LearnPack } from '../domain/packTypes.ts'
import { shapeAnswerIsCorrect } from '../domain/quickCheck.ts'
import { ConceptMarkdown } from './ConceptMarkdown'
import { RevealedAnswer } from './RevealedAnswer'
import { OrderCardInput } from './OrderCardInput'
import { PackVizView } from './ConceptSeeTab'
import { CelebrationBurst, StreakChip } from '../feedback/CelebrationBurst'
import { useCelebration } from '../feedback/useCelebration'
import { feedbackForAnswer } from '../feedback/learnFeedback'
import { TextInput } from '../../components/TextInput'

export interface WarmUpCard {
  id: string
  front: string
  back: string
  cardType?: string
  /** The concept.md `[[cards]]` entry, for `order` items and `picture` visuals (null for glossary cards). */
  template: ConceptCard | null
  /** Title of the prerequisite concept the card comes from. */
  conceptTitle: string
}

export interface WarmUpStripProps {
  cards: readonly WarmUpCard[]
  pack?: LearnPack | null
  onGrade: (cardId: string, grade: ReviewGrade) => void
  onDismiss: () => void
}

interface CardState {
  revealed: boolean
  shapeInput: string
  suggested: ReviewGrade | null
}

const initialCardState: CardState = { revealed: false, shapeInput: '', suggested: null }

/**
 * Warm-up strip (PLAN.md §14.2 M3): shown at the top of a concept's Read tab
 * while the concept isn't done, with up to two cards from the concepts it
 * builds on (picked by `warmUpCardsForConcept`). Each card is answered and
 * graded inline exactly like review — the grade goes through the card's
 * scheduler — and leaves the strip; the strip itself is dismissible.
 * Presentational: the caller (`ConceptWarmUp`) owns the pick and grading.
 */
export function WarmUpStrip({ cards, pack, onGrade, onDismiss }: WarmUpStripProps): ReactNode {
  const [states, setStates] = useState<Record<string, CardState>>({})
  const celebration = useCelebration()
  if (cards.length === 0) return null
  const stateFor = (id: string) => states[id] ?? initialCardState
  const patch = (id: string, next: Partial<CardState>) => setStates((current) => ({ ...current, [id]: { ...(current[id] ?? initialCardState), ...next } }))
  const titles = [...new Set(cards.map((card) => card.conceptTitle))]

  return (
    <section className="learn-warm-up learn-feedback-host" aria-label="Warm up">
      <CelebrationBurst {...celebration.burst} />
      <header className="learn-warm-up-header">
        <h3 className="learn-warm-up-title">Warm up</h3>
        <StreakChip />
        <span className="learn-warm-up-from">{`from ${titles.join(', ')}`}</span>
        <ActionIconButton label="Dismiss warm-up" tooltip="Dismiss warm-up" onClick={onDismiss}>
          <X size={14} />
        </ActionIconButton>
      </header>
      {cards.map((card) => {
        const state = stateFor(card.id)
        const items = card.cardType === 'order' ? card.template?.items : undefined
        const viz = card.cardType === 'picture' ? card.template?.viz : undefined
        let answer: ReactNode
        if (items && items.length > 1) {
          answer = (
            <OrderCardInput
              items={items}
              seed={card.id}
              checked={state.revealed}
              onCheck={(correct) => {
                celebration.show(feedbackForAnswer(correct))
                patch(card.id, { revealed: true, suggested: correct ? 'good' : 'again' })
              }}
            />
          )
        } else if (card.cardType === 'shape' && !state.revealed) {
          answer = (
            <div className="learn-warm-up-shape-row">
              <TextInput
                controlClassName="field-control text-input-control learn-warm-up-shape-input"
                label="Your answer"
                value={state.shapeInput}
                onChange={(shapeInput) => patch(card.id, { shapeInput })}
              />
              <TextButton onClick={() => {
                const correct = shapeAnswerIsCorrect(state.shapeInput, card.back)
                celebration.show(feedbackForAnswer(correct))
                patch(card.id, { revealed: true, suggested: correct ? 'good' : 'again' })
              }}>
                Check
              </TextButton>
            </div>
          )
        } else if (!state.revealed) {
          answer = <TextButton onClick={() => patch(card.id, { revealed: true })}>Show answer</TextButton>
        } else {
          answer = <RevealedAnswer><ConceptMarkdown className="learn-warm-up-back">{card.back || '—'}</ConceptMarkdown></RevealedAnswer>
        }
        return (
          <div key={card.id} className="learn-warm-up-card">
            {viz ? <PackVizView spec={viz} pack={pack} /> : null}
            <ConceptMarkdown className="learn-warm-up-front">{card.front}</ConceptMarkdown>
            {answer}
            {state.revealed ? (
              <div className="learn-warm-up-grades" role="group" aria-label="Grade recall">
                {reviewGrades.map((gradeId) => (
                  <TextButton
                    key={gradeId}
                    className={`flashcard-grade flashcard-grade-${gradeId}${state.suggested === gradeId ? ' flashcard-grade-suggested' : ''}`}
                    onClick={() => {
                      // Flip-and-grade cards are self-graded; auto-checked ones already sounded.
                      if (state.suggested === null) celebration.show(feedbackForAnswer(gradeId !== 'again', { selfGraded: true }))
                      onGrade(card.id, gradeId)
                    }}
                  >
                    {reviewGradeLabels[gradeId]}
                  </TextButton>
                ))}
              </div>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
