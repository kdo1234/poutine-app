import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isEnterKey, isEscapeKey, isImeCompositionKeyEvent, panelShortcutMatches } from '../app/keyboardMatch'
import { RotateCcw } from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import { isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { playHaptic } from '../platform/haptics'
import { ProgressIndicator } from './FormAtoms'
import { TextButton } from './TextButton'
import { ObjectLinkButton } from './ObjectLinkButton'
import { ActionIconButton } from './ActionIconButton'
import { CodeTextEditor } from './lazyEditors'
import {
  currentReviewCardId,
  reviewSessionProgressLabel,
  reviewSessionSummary,
} from '../domain/flashcardReviewSession'
import { reviewGradeButtonLabel, reviewGradeForDigit, reviewGrades, type ReviewGrade } from '../domain/spacedRepetition'
import { isLeechCard, reviewGradeIntervalDays } from '../domain/cardScheduling'
import { learnDayKey } from '../domain/learnDayStart'
import { cardSourcePresentation, cardSourceTitleLookup } from '../app/cardPanelModel'
import {
  beginReviewSession,
  dismissReviewSession,
  dropReviewCard,
  endReviewSession,
  formatReviewElapsed,
  gradeReviewSession,
  reviewSessionReport,
  revealReviewCard,
  useReviewSessionStore,
} from '../app/reviewSessionStore'
import { buryReviewedCard, readReviewedCard, suspendReviewedCard, undoLastCardGrade } from '../app/cardReviewActions'
import { addDaysToDateKey } from '../domain/dateKeys'
import { queryCardsDueOn, queryDueCardRows, queryPracticeCardRows, type ReviewSourceFilter } from '../app/flashcardReviewModel'
import { dueCardsLabel, useDueCards } from '../app/useDueCards'
import { readModelListAvailabilityLabel } from '../app/readModelListRows'
import { interleaveByPage, pickMixedPractice, reviewPageKey } from '../learn/domain/reviewOrder'
import { useReadModel } from '../app/readModel/useReadModel'
import { useReadModelView } from '../app/readModel/hooks'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { indexHasObject } from '../services/readModel/indexPresence'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { useLearnPack } from '../learn/pack/learnPackStore.ts'
import { isLearnCardSourceId, studyIdForSlug } from '../learn/domain/studyIds.ts'
import { shapeAnswerIsCorrect } from '../learn/domain/quickCheck.ts'
import { CelebrationBurst, StreakChip } from '../learn/feedback/CelebrationBurst'
import { useCelebration } from '../learn/feedback/useCelebration'
import { feedbackForAnswer, feedbackForFailedCheck, feedbackForSolved } from '../learn/feedback/learnFeedback'
import { exerciseCardTypes, type CardType } from '../learn/domain/packTypes.ts'
import { learnCardTemplate, leechRoute } from '../learn/domain/learnMemory.ts'
import { useLearnCodeGrader } from '../learn/context/LearnCodeGraderContext.ts'
import { kernelFailureText } from '../learn/kernel/kernelClient'
import { ConceptMarkdown } from '../learn/components/ConceptMarkdown'
import { RevealedAnswer } from '../learn/components/RevealedAnswer'
import { OrderCardInput } from '../learn/components/OrderCardInput'
import { PackVizView } from '../learn/components/ConceptSeeTab'
import { TextInput } from './TextInput'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { openObjectAction } from '../app/actions/objectActions'

const sourceFilterOptions: { id: ReviewSourceFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'learn', label: 'Learn' },
  { id: 'other', label: 'Other' },
]

interface CodeCardState {
  code: string
  message: string | null
  checking: boolean
}

/**
 * Flashcard review surface (flashcards utility panel). Owns one review
 * session at a time: the due queue is snapshotted from the read model when
 * the session starts (read through the primary vault's reader; the counts on
 * screen come from the render-time view), the pure queue/flip transitions live in
 * src/domain/flashcardReviewSession.ts, and grading persists through
 * RecordActions.cardApplyReview (the card's scheduler + shared mutation path).
 *
 * Learn integration (docs/learn-module-design.md §6, v9 §11.1): an
 * All/Learn/Other segmented control filters the due queue by `sourceId`
 * prefix (persisted for as long as this panel stays mounted); Learn card
 * faces render as markdown+KaTeX via `ConceptMarkdown`; `shape` cards get a
 * typed-answer auto-grade and `order` cards a tap-to-order auto-grade
 * (`OrderCardInput`), both of which the learner can override; `code` and
 * `bug` cards run the exercise through `LearnCodeGrader` and
 * auto-grade/advance; `picture` cards show their visual (`PackVizView`)
 * above the question; `why` / `predict` / `term` cards are self-graded text.
 * A leech (lapses ≥ 3, PLAN.md §14.2 M4) shows "Relearn <concept>" and its
 * prerequisites. Non-Learn cards keep the original plain-text reveal.
 * Grading goes through `cardApplyReview`, which applies each card's FSRS schedule
 * (src/domain/cardScheduling.ts).
 *
 * Keyboard: Space/Enter flips the current card; 1-4 grade
 * Again/Hard/Good/Easy once the back is revealed.
 */
export function FlashcardReviewPanel({ initialFilter = 'all' }: { initialFilter?: ReviewSourceFilter } = {}): ReactNode {
  const readModelView = useReadModelView()
  const { primary: readModel } = useReadModel()
  const { workspaceReady } = useVaultSettings()
  const { cardApplyReview } = useRecordActions()
  const celebration = useCelebration()
  const { navActions } = useNavigation()
  const { pack } = useLearnPack()
  const learnCodeGrader = useLearnCodeGrader()
  const stored = useReviewSessionStore()
  const session = stored.session
  const cardsById = stored.cardsById
  const deviceClass = useDeviceClass()
  const phone = isPhoneDeviceClass(deviceClass)
  const [saving, setSaving] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<ReviewSourceFilter>(initialFilter)
  const [shapeAnswer, setShapeAnswer] = useState('')
  const [shapeSuggestedGrade, setShapeSuggestedGrade] = useState<ReviewGrade | null>(null)
  const [codeState, setCodeState] = useState<CodeCardState>({ code: '', message: null, checking: false })
  const [gradeIntervals, setGradeIntervals] = useState<Partial<Record<ReviewGrade, number | null>> | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const swipeStart = useRef<{ x: number; y: number } | null>(null)

  // The one due-cards owner (badges agree); the filter narrows only this session's queue (K8).
  const dueCards = useDueCards(sourceFilter)
  const due = dueCards.queue
  const dueLabel = dueCardsLabel(dueCards, sourceFilter)

  const startSession = useCallback(async () => {
    const sessionDay = learnDayKey()
    const queue = await resolveReadModelView(readModel, (view) => queryDueCardRows(view, sessionDay, undefined, sourceFilter))
    // Interleaved (PLAN.md §16.1 item 6): no two cards from one page in a row where avoidable.
    const rows = interleaveByPage(queue.rows, reviewPageKey)
    beginReviewSession(rows.map((row) => row.id), rows)
  }, [readModel, sourceFilter])

  const practicePool = useMemo(() => queryPracticeCardRows(readModelView), [readModelView])
  const startMixedPractice = useCallback(async () => {
    const { rows } = await resolveReadModelView(readModel, (view) => queryPracticeCardRows(view))
    const stepOf = new Map((pack?.concepts ?? []).map((concept) => [concept.id, concept.step] as const))
    const ids = pickMixedPractice(
      rows.map((row) => ({
        id: row.id,
        step: stepOf.get(reviewPageKey(row)) ?? null,
        page: reviewPageKey(row),
        strength: row.fsrsStability,
      })),
    )
    beginReviewSession(ids, rows)
  }, [readModel, pack])
  const mixedPracticeButton =
    practicePool.rows.length >= 2 ? (
      <TextButton onClick={() => void startMixedPractice()} title="Up to 10 of your weakest Learn cards, mixed across steps">
        Mixed practice
      </TextButton>
    ) : null

  const currentId = session ? currentReviewCardId(session) : null
  const currentCard = currentId ? cardsById.get(currentId) ?? null : null
  const revealed = session?.revealed ?? false

  const learnMeta = useMemo(() => {
    if (!currentCard || !isLearnCardSourceId(currentCard.sourceId)) return null
    return learnCardTemplate(pack, currentCard)
  }, [currentCard, pack])
  const leech = useMemo(() => (currentCard && isLearnCardSourceId(currentCard.sourceId) ? leechRoute(pack, currentCard) : null), [currentCard, pack])
  const sourceLookup = useMemo(
    () => cardSourceTitleLookup(readModelView, currentCard && !isLearnCardSourceId(currentCard.sourceId) ? currentCard.sourceId : undefined),
    [readModelView, currentCard],
  )
  const sourceLink = cardSourcePresentation(sourceLookup.kind ? currentCard?.sourceId : undefined, sourceLookup.title, sourceLookup.loading)

  // The answer this card got wrong last time, from the card: this attempt's waits for the grade, in one write.
  const lastWrongAnswer = currentCard?.lastWrongAnswer || null
  // What this attempt's Check found: an answer, null for a right one, undefined before a Check.
  const [checkedWrongAnswer, setCheckedWrongAnswer] = useState<string | null | undefined>(undefined)

  // Reset per-card interactive state whenever the current card changes.
  useEffect(() => {
    setShapeAnswer('')
    setShapeSuggestedGrade(null)
    setCheckedWrongAnswer(undefined)
    setCodeState({ code: learnMeta?.exercise?.starter ?? '', message: null, checking: false })
    // learnMeta is derived from currentId + pack; keying on currentId alone avoids re-resetting on unrelated pack identity churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId])

  const flip = useCallback(() => {
    revealReviewCard()
  }, [])

  useEffect(() => {
    if (!revealed || !currentId || stored.practice) {
      setGradeIntervals(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const card = await readReviewedCard(currentId)
        if (cancelled) return
        if (!card) {
          setGradeIntervals(null)
          return
        }
        const todayKey = learnDayKey()
        const next: Partial<Record<ReviewGrade, number | null>> = {}
        for (const gradeId of reviewGrades) next[gradeId] = reviewGradeIntervalDays(card, gradeId, todayKey)
        setGradeIntervals(next)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return () => { cancelled = true }
  }, [revealed, currentId, stored.practice])

  /**
   * Persists a grade for the current card. `auto` bypasses the "must be
   * revealed first" requirement for the Learn code-cloze auto-grader (design
   * §6), which advances immediately on Check — it also force-marks the
   * session revealed so `advanceAfterGrade` still applies.
   */
  const grade = useCallback((nextGrade: ReviewGrade, options: { auto?: boolean } = {}) => {
    if (!session || !currentId || saving) return
    if (!options.auto && !session.revealed) return
    // Flip-and-grade cards are self-graded; auto-checked ones already sounded at Check. The praise
    // waits for the save, so a grade that failed to save is never praised.
    const praise = !options.auto && shapeSuggestedGrade === null
    const row = cardsById.get(currentId)
    if (!row) {
      dropReviewCard(currentId)
      return
    }
    if (phone) playHaptic('medium')
    if (stored.practice) {
      if (praise) celebration.show(feedbackForAnswer(nextGrade !== 'again', { selfGraded: true }))
      gradeReviewSession(nextGrade)
      return
    }
    // Saving from here on, so a second grade can't start meanwhile. By id: the review reads
    // the card from its file (a read-model row leaves out its reviewLog, STORE-4).
    setSaving(true)
    void (async () => {
      try {
        const saved = await cardApplyReview(currentId, nextGrade, learnDayKey(), checkedWrongAnswer)
        if (saved) {
          setCheckedWrongAnswer(undefined)
          if (praise) celebration.show(feedbackForAnswer(nextGrade !== 'again', { selfGraded: true }))
          gradeReviewSession(nextGrade)
          return
        }
        // A card the index confirms gone (deleted meanwhile) leaves the session; any other failure keeps it.
        if (await indexHasObject(readModel, 'card', currentId) === false) dropReviewCard(currentId)
      } catch (error) {
        reportUiPromiseFailure(error)
      } finally {
        setSaving(false)
      }
    })()
  }, [session, currentId, saving, cardsById, readModel, cardApplyReview, shapeSuggestedGrade, checkedWrongAnswer, celebration, phone, stored.practice])

  const runCodeCheck = useCallback(async () => {
    if (!currentCard || !learnMeta?.concept || !learnMeta.exercise) return
    setCodeState((current) => ({ ...current, checking: true, message: null }))
    let result: { passed: boolean; message?: string }
    try {
      result = await learnCodeGrader(learnMeta.concept.id, learnMeta.exercise.id, codeState.code)
    } catch (error) {
      setCodeState((current) => ({ ...current, checking: false, message: kernelFailureText(error) }))
      return
    }
    setCodeState((current) => ({ ...current, checking: false, message: result.message ?? (result.passed ? 'Passed.' : 'Failed.') }))
    celebration.show(result.passed ? feedbackForSolved() : feedbackForFailedCheck())
    const computedGrade: ReviewGrade = result.passed ? (revealed ? 'hard' : 'good') : 'again'
    grade(computedGrade, { auto: true })
  }, [currentCard, learnMeta, codeState.code, learnCodeGrader, revealed, grade, celebration])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!session || stored.ended) return
      if (isImeCompositionKeyEvent(event)) return
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if (panelShortcutMatches('flashcards.undoGrade', event)) {
        if (typing) return
        event.preventDefault()
        void undoLastCardGrade()
        return
      }
      if (!currentReviewCardId(session) && !isEscapeKey(event)) return
      // F1: a bare modifier combo (Cmd+1…4 is commonly tab-switching) or a
      // held-down repeat must never grade the card. Cmd+digits stay with the app.
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      // F1: scope to this panel — ignore the shortcut while some other panel
      // (a split editor, another utility panel, …) holds focus.
      const container = containerRef.current
      const active = document.activeElement
      if (!container || (active !== document.body && !container.contains(active))) return
      if (typing) return
      if (isEscapeKey(event)) {
        event.preventDefault()
        endReviewSession()
        return
      }
      if (!currentReviewCardId(session)) return
      if (event.key === 'e' || event.key === 'E') {
        if (!currentId) return
        event.preventDefault()
        openObjectAction(navActions, { kind: 'card', id: currentId })
        return
      }
      if (event.key === 'S' && event.shiftKey && currentId) {
        event.preventDefault()
        void (async () => {
          try {
            const saved = await suspendReviewedCard(currentId)
            if (saved) dropReviewCard(currentId)
          } catch (error: unknown) {
            return reportUiPromiseFailure(error)
          }
        })()
        return
      }
      if (event.key === 'B' && event.shiftKey && currentId) {
        event.preventDefault()
        void (async () => {
          try {
            const saved = await buryReviewedCard(currentId, learnDayKey())
            if (saved) dropReviewCard(currentId)
          } catch (error: unknown) {
            return reportUiPromiseFailure(error)
          }
        })()
        return
      }
      if (event.key === ' ' || isEnterKey(event)) {
        if (!session.revealed) {
          event.preventDefault()
          flip()
        }
        return
      }
      const digit = Number(event.key)
      if (session.revealed && digit >= 1 && digit <= 4) {
        event.preventDefault()
        grade(reviewGradeForDigit[digit as 1 | 2 | 3 | 4])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [session, stored.ended, flip, grade, currentId, navActions])

  const shellClass = `screen-content flashcard-review${phone ? ' flashcard-review-phone' : ''}`

  if (!workspaceReady) {
    return <div className={shellClass}><ProgressIndicator label="Waiting for the workspace index…" /></div>
  }

  const sourceFilterControl = (
    <div className="flashcard-review-source-filter" role="group" aria-label="Filter reviewed cards">
      {sourceFilterOptions.map((option) => (
        <TextButton
          key={option.id}
          className={sourceFilter === option.id ? 'button-selected' : undefined}
          onClick={() => setSourceFilter(option.id)}
        >
          {option.label}
        </TextButton>
      ))}
    </div>
  )

  if (!session) {
    return (
      <div className={shellClass}>
        <div className="flashcard-review-intro">
          {sourceFilterControl}
          <p className="flashcard-review-count">
            {due.loading
              ? readModelListAvailabilityLabel({ loading: true })
              : due.error
                ? due.error
                : due.totalCount === 0
                  ? 'No cards are due. New and lapsed cards appear here on their due day.'
                  : `${due.totalCount} card${due.totalCount === 1 ? '' : 's'} due for review${dueLabel?.includes('in this deck') ? ` (${dueLabel})` : ''}.`}
          </p>
          <div className="flashcard-review-summary-actions">
            <TextButton disabled={Boolean(due.loading) || Boolean(due.error) || due.totalCount === 0} onClick={() => void startSession()}>
              Start review
            </TextButton>
            {mixedPracticeButton}
          </div>
        </div>
      </div>
    )
  }

  const summary = reviewSessionSummary(session)
  if (stored.ended || summary.done || !currentCard) {
    const report = reviewSessionReport(stored)
    const tomorrow = queryCardsDueOn(readModelView, addDaysToDateKey(learnDayKey(), 1))
    return (
      <div className={shellClass}>
        <div className="flashcard-review-intro">
          <p className="flashcard-review-count">
            {`Session complete — ${report.reviewed} reviewed`}
            {report.recalledPercent == null ? '' : `, ${report.recalledPercent}% recalled`}
            {`, ${formatReviewElapsed(report.elapsedMs)}`}
            {summary.relearned > 0 ? `, ${summary.relearned} relearned` : ''}
          </p>
          <p className="flashcard-review-count">
            {`Again ${report.counts.again}, Hard ${report.counts.hard}, Good ${report.counts.good}, Easy ${report.counts.easy}`}
          </p>
          {tomorrow.loading || tomorrow.error ? null : (
            <p className="flashcard-review-count">{`Next due: ${tomorrow.totalCount} tomorrow`}</p>
          )}
          <div className="flashcard-review-summary-actions">
            {report.missed > 0 ? (
              <TextButton onClick={() => {
                const missed = stored.missedIds.flatMap((id) => {
                  const row = stored.cardsById.get(id)
                  return row ? [row] : []
                })
                beginReviewSession(stored.missedIds, missed, true)
              }}
              >
                {`Review the ${report.missed} missed again`}
              </TextButton>
            ) : null}
            {stored.grades.length > 0 ? <TextButton onClick={() => void undoLastCardGrade()}>Undo last</TextButton> : null}
            {due.totalCount > 0 ? (
              <TextButton icon={<RotateCcw size={14} />} onClick={() => void startSession()}>Review again</TextButton>
            ) : null}
            {mixedPracticeButton}
            <TextButton onClick={() => dismissReviewSession()}>Done</TextButton>
          </div>
        </div>
      </div>
    )
  }

  const isLearnCard = isLearnCardSourceId(currentCard.sourceId)
  const conceptTitle = learnMeta?.concept?.title
  const conceptSlug = learnMeta?.concept?.id

  function openConcept() {
    if (conceptSlug) openObjectAction(navActions, { kind: 'study', id: studyIdForSlug(conceptSlug) })
  }

  const conceptLink = isLearnCard && conceptTitle ? (
    <TextButton className="flashcard-review-concept-link" onClick={openConcept}>{conceptTitle}</TextButton>
  ) : null

  const leechNotice = leech ? (
    <div className="flashcard-review-leech" role="note" aria-label="Struggling card">
      <p className="flashcard-review-leech-text">
        {`Missed ${currentCard.lapses} times. A missing idea is more likely than a bad memory.`}
      </p>
      <ObjectLinkButton
        target={{ kind: 'study', id: studyIdForSlug(leech.concept.id), title: leech.concept.title }}
        onOpen={(mode) => openObjectAction(navActions, { kind: 'study', id: studyIdForSlug(leech.concept.id) }, mode)}
      >
        {`Relearn ${leech.concept.title}`}
      </ObjectLinkButton>
      {leech.prerequisites.length > 0 ? (
        <div className="flashcard-review-leech-prereqs" role="group" aria-label="Prerequisites">
          <span className="flashcard-review-leech-label">Builds on:</span>
          {leech.prerequisites.map((prerequisite) => (
            <ObjectLinkButton
              key={prerequisite.id}
              variant="subtle"
              target={{ kind: 'study', id: studyIdForSlug(prerequisite.id), title: prerequisite.title }}
              onOpen={(mode) => openObjectAction(navActions, { kind: 'study', id: studyIdForSlug(prerequisite.id) }, mode)}
            >
              {prerequisite.title}
            </ObjectLinkButton>
          ))}
        </div>
      ) : null}
    </div>
  ) : null

  const cardType = currentCard.cardType as CardType | undefined
  const orderItems = cardType === 'order' ? learnMeta?.conceptCard?.items : undefined
  const pictureViz = cardType === 'picture' ? learnMeta?.conceptCard?.viz : undefined

  let body: ReactNode
  if (orderItems && orderItems.length > 1) {
    body = (
      <div className="flashcard-review-face flashcard-review-order">
        {conceptLink}
        <ConceptMarkdown className="flashcard-review-text">{currentCard.front}</ConceptMarkdown>
        <OrderCardInput
          key={currentCard.id}
          items={orderItems}
          seed={currentCard.learnRef ?? currentCard.id}
          checked={revealed}
          disabled={saving}
          onCheck={(correct, order) => {
            celebration.show(feedbackForAnswer(correct))
            setShapeSuggestedGrade(correct ? 'good' : 'again')
            setCheckedWrongAnswer(correct ? null : order.join(' → '))
            flip()
          }}
        />
        {revealed && lastWrongAnswer ? <p className="flashcard-review-last-wrong">{`Last time you answered: ${lastWrongAnswer}`}</p> : null}
      </div>
    )
  } else if (pictureViz) {
    body = (
      <div className="flashcard-review-face flashcard-review-picture">
        {conceptLink}
        <PackVizView spec={pictureViz} pack={pack} />
        <ConceptMarkdown className="flashcard-review-text">{currentCard.front}</ConceptMarkdown>
        {revealed ? (
          <RevealedAnswer><ConceptMarkdown className="flashcard-review-text flashcard-review-picture-back">{currentCard.back || '—'}</ConceptMarkdown></RevealedAnswer>
        ) : (
          <TextButton onClick={flip}>Show answer</TextButton>
        )}
      </div>
    )
  } else if (currentCard.cardType === 'shape') {
    body = (
      <div className="flashcard-review-face flashcard-review-shape">
        {conceptLink}
        <ConceptMarkdown className="flashcard-review-text">{currentCard.front}</ConceptMarkdown>
        {!revealed ? (
          <div className="flashcard-review-shape-row">
            <TextInput
              controlClassName="field-control text-input-control flashcard-review-shape-input"
              label="Your answer"
              value={shapeAnswer}
              onChange={setShapeAnswer}
            />
            <TextButton
              onClick={() => {
                const correct = shapeAnswerIsCorrect(shapeAnswer, currentCard.back)
                celebration.show(feedbackForAnswer(correct))
                setShapeSuggestedGrade(correct ? 'good' : 'again')
                setCheckedWrongAnswer(correct ? null : shapeAnswer)
                flip()
              }}
            >
              Check
            </TextButton>
          </div>
        ) : (
          <>
            <p className="flashcard-review-text">{currentCard.back || '—'}</p>
            {lastWrongAnswer ? <p className="flashcard-review-last-wrong">{`Last time you answered: ${lastWrongAnswer}`}</p> : null}
          </>
        )}
      </div>
    )
  } else if (cardType && exerciseCardTypes.includes(cardType) && learnMeta?.exercise && learnMeta.concept) {
    body = (
      <div className="flashcard-review-face flashcard-review-code">
        {conceptLink}
        <ConceptMarkdown className="flashcard-review-text">{currentCard.front}</ConceptMarkdown>
        <Suspense fallback={<ProgressIndicator label="Loading editor…" />}>
          <CodeTextEditor
            ariaLabel="Your code"
            language="python"
            value={codeState.code}
            onChange={(value) => setCodeState((current) => ({ ...current, code: value }))}
            autoGrow
          />
        </Suspense>
        <div className="flashcard-review-code-actions">
          <TextButton disabled={codeState.checking || saving} onClick={() => void runCodeCheck()}>
            {codeState.checking ? 'Checking…' : 'Check'}
          </TextButton>
          {!revealed ? <TextButton variant="subtle" onClick={flip}>Show hint</TextButton> : null}
        </div>
        {codeState.message ? <p className="flashcard-review-code-message">{codeState.message}</p> : null}
        {revealed ? <p className="flashcard-review-text flashcard-review-hint-text">{currentCard.back || '—'}</p> : null}
      </div>
    )
  } else {
    // F6: a plain region, not a button — an aria-label on a wrapping button
    // replaces its accessible name, which hides everything inside (the card
    // text itself) from screen readers. The front/back text is ordinary
    // readable content; "Show answer" is a real, separately-labelled button.
    body = (
      <div
        role="presentation"
        className={`flashcard-review-card${revealed ? ' flashcard-review-card-revealed' : ''}`}
        onClick={() => { if (!revealed) flip() }}
      >
        <div className="flashcard-review-face">
          {conceptLink}
          <span className="flashcard-review-face-label">{revealed ? 'Back' : 'Front'}</span>
          {revealed ? (
            <RevealedAnswer>
              {isLearnCard ? <ConceptMarkdown className="flashcard-review-text">{currentCard.back || '—'}</ConceptMarkdown> : <p className="flashcard-review-text">{currentCard.back || '—'}</p>}
            </RevealedAnswer>
          ) : isLearnCard ? (
            <ConceptMarkdown className="flashcard-review-text">{currentCard.front}</ConceptMarkdown>
          ) : (
            <p className="flashcard-review-text">{currentCard.front}</p>
          )}
        </div>
        {!revealed ? (
          <div className="flashcard-review-reveal-row">
            <TextButton onClick={flip}>Show answer</TextButton>
            {phone ? null : <span className="flashcard-review-hint">or press Space</span>}
          </div>
        ) : null}
      </div>
    )
  }

  // Code cards can auto-grade via Check (see runCodeCheck), but the manual
  // buttons stay available once hint-revealed too — the fallback path while
  // `LearnCodeGrader` is still the default "Python not available yet" stub
  // (design §6): reveal the hint, then self-grade without running Check.
  const showGradeButtons = revealed

  return (
    <div
      className={`${shellClass} learn-feedback-host`}
      ref={containerRef}
      onPointerDown={(event) => {
        if (!phone) return
        swipeStart.current = { x: event.clientX, y: event.clientY }
      }}
      onPointerUp={(event) => {
        if (!phone || !swipeStart.current || !revealed) return
        const dx = event.clientX - swipeStart.current.x
        const dy = event.clientY - swipeStart.current.y
        swipeStart.current = null
        if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return
        grade(dx < 0 ? 'again' : 'good')
      }}
    >
      <CelebrationBurst {...celebration.burst} />
      <div className="flashcard-review-progress">
        <span>{reviewSessionProgressLabel(session)}</span>
        <StreakChip />
        {sourceLink && sourceLookup.kind && currentCard.sourceId ? (
          <ObjectLinkButton
            target={{ kind: sourceLookup.kind, id: currentCard.sourceId, title: sourceLink.title }}
            onOpen={(mode) => {
              if (!sourceLookup.kind || !currentCard.sourceId) return
              openObjectAction(navActions, { kind: sourceLookup.kind, id: currentCard.sourceId }, mode)
            }}
          >
            {`from ${sourceLink.title}`}
          </ObjectLinkButton>
        ) : null}
        {isLeechCard(currentCard) && !leech ? <span className="flashcard-review-leech-chip" role="note">Leech</span> : null}
        {phone ? <TextButton onClick={() => void undoLastCardGrade()}>Undo</TextButton> : null}
        <ActionIconButton
          label="Edit card"
          tooltip="Edit card"
          onClick={() => openObjectAction(navActions, { kind: 'card', id: currentCard.id })}
        >
          <EditActionIcon size={14} />
        </ActionIconButton>
      </div>
      {leechNotice}
      {body}
      {showGradeButtons ? (
        <div className="flashcard-review-grades" role="group" aria-label="Grade recall">
          {reviewGrades.map((gradeId, index) => (
            <TextButton
              key={gradeId}
              className={`flashcard-grade flashcard-grade-${gradeId}${shapeSuggestedGrade === gradeId ? ' flashcard-grade-suggested' : ''}`}
              disabled={saving}
              onClick={() => grade(gradeId)}
            >
              {reviewGradeButtonLabel(gradeId, gradeIntervals?.[gradeId] ?? null, phone ? null : index + 1)}
            </TextButton>
          ))}
        </div>
      ) : null}
    </div>
  )
}
