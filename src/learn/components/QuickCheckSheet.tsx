import { useMemo, useState, type ReactNode } from 'react'
import { BottomSheet } from '../../components/BottomSheet'
import { TextButton } from '../../components/TextButton'
import { reviewGradeLabels, reviewGrades, type ReviewGrade } from '../../domain/spacedRepetition'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import { quickCheckCardsForConcept, shapeAnswerIsCorrect } from '../domain/quickCheck.ts'
import { formatLearnRef } from '../domain/studyIds.ts'
import { ConceptMarkdown } from './ConceptMarkdown'
import { RevealedAnswer } from './RevealedAnswer'
import { OrderCardInput } from './OrderCardInput'
import { PackVizView } from './ConceptSeeTab'
import { answerMistakeCard, type MistakeCardDraft } from '../domain/mistakeCards.ts'
import { CelebrationBurst, StreakChip } from '../feedback/CelebrationBurst'
import { useCelebration } from '../feedback/useCelebration'
import { feedbackForAnswer } from '../feedback/learnFeedback'
import { TextInput } from '../../components/TextInput'
import { reportUiPromiseFailure } from '../../app/appNoticeStore'
import { EmptyState } from '../../components/FormAtoms'

export interface QuickCheckAnswer {
  learnRef: string
  grade: ReviewGrade
}

export interface QuickCheckSheetProps {
  /** The finished check is being written: both actions wait. */
  saving?: boolean
  concept: PackConcept
  /** The pack, so `picture` cards can resolve `snapshot:` visuals. */
  pack?: LearnPack | null
  onFinish: (answers: QuickCheckAnswer[]) => void
  onCancel: () => void
  /** "Save this mistake as a card" on a wrong typed answer (PLAN.md §16.1 item 4). */
  onSaveMistake?: (draft: MistakeCardDraft) => Promise<boolean>
}

interface CardState {
  learnRef: string
  revealed: boolean
  shapeInput: string
  grade: ReviewGrade | null
  /** The learner's wrong answer, as text, once a typed card was checked wrong. */
  wrongAnswer?: string
  mistakeSaved?: boolean
}

/**
 * Quick check bottom sheet (docs/learn-module-design.md §6, PLAN.md §4.4):
 * 2 of the concept's quick-checkable cards (`quickCheckCardTypes`), shown together.
 * "Next concept" is enabled once every card has an answer; it hands the
 * answers up so the caller can create the concept's cards and record these
 * as each answered card's first review before navigating. "Skip for
 * now" (and dismissing the sheet) navigates without creating anything —
 * the study stays in-progress.
 */
export function QuickCheckSheet({ concept, pack, saving = false, onFinish, onCancel, onSaveMistake }: QuickCheckSheetProps): ReactNode {
  const quickCheckCards = useMemo(() => quickCheckCardsForConcept(concept), [concept])

  const [states, setStates] = useState<Record<string, CardState>>(() =>
    Object.fromEntries(
      quickCheckCards.map(({ card }) => {
        const learnRef = formatLearnRef({ slug: concept.id, cardId: card.id })
        return [learnRef, { learnRef, revealed: false, shapeInput: '', grade: null }]
      }),
    ),
  )

  function patchState(learnRef: string, patch: Partial<CardState>) {
    setStates((current) => {
      const state = current[learnRef]
      return state ? { ...current, [learnRef]: { ...state, ...patch } } : current
    })
  }

  const celebration = useCelebration()
  /** Plays the answer's sound, updates the streak, and celebrates milestones. */
  function giveFeedback(correct: boolean, selfGraded = false) {
    celebration.show(feedbackForAnswer(correct, { selfGraded }))
  }

  function mistakeButton(learnRef: string, question: string, correct: string) {
    const state = states[learnRef]
    if (!onSaveMistake || !state?.wrongAnswer) return null
    if (state.mistakeSaved) return <p className="learn-exercise-mistake-saved" role="status">Saved as a card.</p>
    return (
      <TextButton
        variant="subtle"
        onClick={() => {
          void (async () => {
            try {
              const saved = await onSaveMistake(answerMistakeCard({ question, yourAnswer: state.wrongAnswer ?? '', correct }))
              if (saved) patchState(learnRef, { mistakeSaved: true })
            } catch (error: unknown) {
              return reportUiPromiseFailure(error)
            }
          })()
        }}
      >
        Save this mistake as a card
      </TextButton>
    )
  }

  const allAnswered = quickCheckCards.every(({ card }) => states[formatLearnRef({ slug: concept.id, cardId: card.id })]?.grade !== null)

  function handleNextConcept() {
    const answers: QuickCheckAnswer[] = quickCheckCards
      .map(({ card }) => states[formatLearnRef({ slug: concept.id, cardId: card.id })])
      .filter((state): state is CardState & { grade: ReviewGrade } => Boolean(state?.grade))
      .map((state) => ({ learnRef: state.learnRef, grade: state.grade }))
    onFinish(answers)
  }

  return (
    <BottomSheet
      open
      title={`Quick check · ${concept.title}`}
      ariaLabel="Quick check"
      onClose={onCancel}
      bodyClassName="learn-quick-check-body"
      actionsClassName="learn-quick-check-actions"
      actions={
        <>
          <StreakChip />
          <TextButton disabled={saving} onClick={onCancel}>Not now</TextButton>
          <TextButton disabled={!allAnswered || saving} onClick={handleNextConcept}>{saving ? 'Saving…' : 'Mark concept done'}</TextButton>
        </>
      }
    >
      <div className="learn-feedback-host">
      <CelebrationBurst {...celebration.burst} />
      {quickCheckCards.length === 0 ? (
        <EmptyState className="learn-quick-check-empty">No quick-check cards for this concept yet.</EmptyState>
      ) : (
        quickCheckCards.map(({ card }) => {
          const learnRef = formatLearnRef({ slug: concept.id, cardId: card.id })
          const state = states[learnRef]
          if (!state) return null

          if (card.type === 'order' && card.items && card.items.length > 1) {
            return (
              <div key={learnRef} className="learn-quick-check-card">
                <ConceptMarkdown className="learn-quick-check-front">{card.front}</ConceptMarkdown>
                <OrderCardInput
                  items={card.items}
                  seed={learnRef}
                  checked={state.revealed}
                  onCheck={(correct, order) => {
                    giveFeedback(correct)
                    patchState(learnRef, { revealed: true, grade: correct ? 'good' : 'again', ...(correct ? {} : { wrongAnswer: order.join(' → ') }) })
                  }}
                />
                {mistakeButton(learnRef, card.front, card.items.join(' → '))}
              </div>
            )
          }

          if (card.type === 'shape') {
            return (
              <div key={learnRef} className="learn-quick-check-card">
                <ConceptMarkdown className="learn-quick-check-front">{card.front}</ConceptMarkdown>
                <div className="learn-quick-check-shape-row">
                  <TextInput
                    controlClassName="field-control text-input-control learn-quick-check-shape-input"
                    label="Your answer"
                    value={state.shapeInput}
                    disabled={state.revealed}
                    onChange={(shapeInput) => patchState(learnRef, { shapeInput })}
                  />
                  <TextButton
                    disabled={state.revealed}
                    onClick={() => {
                      const correct = shapeAnswerIsCorrect(state.shapeInput, card.back)
                      giveFeedback(correct)
                      patchState(learnRef, { revealed: true, grade: correct ? 'good' : 'again', ...(correct ? {} : { wrongAnswer: state.shapeInput }) })
                    }}
                  >
                    Check
                  </TextButton>
                </div>
                {state.revealed ? (
                  <p className="learn-quick-check-feedback" data-correct={state.grade === 'good' ? 'true' : 'false'}>
                    {state.grade === 'good' ? 'Correct.' : `Not quite — ${card.back}`}
                  </p>
                ) : null}
                {mistakeButton(learnRef, card.front, card.back)}
              </div>
            )
          }

          return (
            <div key={learnRef} className="learn-quick-check-card">
              {card.type === 'picture' && card.viz ? <PackVizView spec={card.viz} pack={pack} /> : null}
              <ConceptMarkdown className="learn-quick-check-front">{card.front}</ConceptMarkdown>
              {!state.revealed ? (
                <TextButton onClick={() => patchState(learnRef, { revealed: true })}>Show answer</TextButton>
              ) : (
                <>
                  <RevealedAnswer><ConceptMarkdown className="learn-quick-check-back">{card.back}</ConceptMarkdown></RevealedAnswer>
                  <div className="learn-quick-check-grades" role="group" aria-label="Grade recall">
                    {reviewGrades.map((gradeId) => (
                      <TextButton
                        key={gradeId}
                        className={`flashcard-grade flashcard-grade-${gradeId}${state.grade === gradeId ? ' button-selected' : ''}`}
                        onClick={() => {
                          if (state.grade === null) giveFeedback(gradeId !== 'again', true)
                          patchState(learnRef, { grade: gradeId })
                        }}
                      >
                        {reviewGradeLabels[gradeId]}
                      </TextButton>
                    ))}
                  </div>
                </>
              )}
            </div>
          )
        })
      )}
      </div>
    </BottomSheet>
  )
}
