import { useInsertionEffect, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, CircleHelp, Eye, GraduationCap } from 'lucide-react'
import { ObjectTabs } from '../../components/ObjectPanelShared'
import { PhoneActionOverflow, PhoneOverflowItem } from '../../components/ObjectDetailPanel'
import { TextButton } from '../../components/TextButton'
import type { WorkspaceOpenMode } from '../../app/types'
import { isPhoneDeviceClass, type DeviceClass } from '../../app/deviceClass'
import { isNativeIPhone } from '../../platform/iosNativeChrome'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import type { MistakeCardDraft } from '../domain/mistakeCards.ts'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import type { MasteryState } from '../domain/mastery.ts'
import { conceptNeighbors, conceptPositionLabel, neededByChain, stepRecapFor } from '../domain/pathNav.ts'
import { saveConceptPlace, scrollParentOf } from '../domain/conceptPlace.ts'
import { createDebouncedSave } from '../../app/pendingSaves'
import { conceptCourseId, packCourses, scopePackToCourse } from '../domain/courses.ts'
import { ConceptReadTab, type ConceptReadCard, type ConceptReadConfusion } from './ConceptReadTab'
import { ConceptSeeTab } from './ConceptSeeTab'
import { ConceptRunTab } from './ConceptRunTab'
import { PipelineStrip } from './PipelineStrip'
import { GlossaryContext, type GlossaryLookup } from './glossaryContext'
import type { KernelClient } from '../kernel/kernelClient'
import './learn.css'

type ConceptTab = 'read' | 'see' | 'run'

const conceptTabs = [
  { id: 'read' as const, label: 'Read' },
  { id: 'see' as const, label: 'See' },
  { id: 'run' as const, label: 'Run' },
]

/** Scroll-place writes wait out a fling instead of saving on every scroll event. */
const PLACE_SAVE_DEBOUNCE_MS = 250

export interface ConceptViewProps {
  pack: LearnPack
  concept: PackConcept
  status: MasteryState
  cards: readonly ConceptReadCard[]
  /** The warm-up strip for the Read tab (PLAN.md §14.2 M3) — the caller renders `ConceptWarmUp` while the concept isn't done. */
  warmUp?: ReactNode
  deviceClass: DeviceClass
  onNavigateConcept: (conceptId: string) => void
  /** Opens the concept's quiz (the quick check). Navigation never triggers it — the learner asks for it. */
  onStartQuiz?: () => void
  onMarkKnown: () => void
  onOpenCard: (cardId: string, mode?: WorkspaceOpenMode) => void
  /** The one kernel client for the app session (design §4) — powers the Run tab. */
  kernel?: KernelClient
  /** The concept's `study.notebook` body field (design §5), or `''`/undefined before a study record exists. */
  notebook?: string
  /** Debounced Run-tab notebook persistence — forwarded to `ConceptRunTab`. */
  onSaveNotebook?: (markdown: string) => Promise<unknown> | void
  /** Whether the concept's study record is already `state: "done"`. */
  isDone?: boolean
  /** A `kind: "project"` concept just had every exercise pass — the caller marks the study record done. */
  onCompleted?: () => void
  /** Same trigger as `onCompleted`, reserved for a future lane (cards) to hook onto. */
  onConceptCompleted?: (slug: string) => void
  /** "Explain it back" (PLAN.md §16.1 item 3): the configured chat model, and saving the explain card. */
  askModel?: (prompt: string) => Promise<string>
  onSaveExplanation?: (explanation: string, grade: ReviewGrade) => Promise<boolean>
  /** "This confused me" (PLAN.md §17 item 2), passed to the Read tab. */
  confusion?: ConceptReadConfusion
  /** Saves a mistake as a Learn card (PLAN.md §16.1 item 4); forwarded to the Run tab and the quick check. */
  onSaveMistake?: (draft: MistakeCardDraft) => Promise<boolean>
  initialTab?: ConceptTab
  /** Scroll position to restore when this view first opens (Continue, PLAN.md §16.3 item 10). */
  initialScrollTop?: number
}

/**
 * Concept view (design §… / PLAN.md §4.3): header, Read · See · Run tabs,
 * and the ← / → pager. Purely presentational — data comes from the pack +
 * props, and all persistence (study creation, "I already know this") is
 * the caller's job, so this renders identically inside the Learn utility
 * panel and inside the `study` object panel.
 *
 * The pager keeps the current tab: `activeTab` is local state that
 * survives a `concept` prop change as long as the caller keeps this
 * component mounted (no `key={concept.id}`).
 */
export function ConceptView({
  pack,
  concept,
  status,
  cards,
  warmUp,
  deviceClass,
  onNavigateConcept,
  onStartQuiz,
  onMarkKnown,
  onOpenCard,
  kernel,
  notebook,
  onSaveNotebook,
  isDone,
  onCompleted,
  onConceptCompleted,
  onSaveMistake,
  askModel,
  onSaveExplanation,
  confusion,
  initialTab = 'read',
  initialScrollTop = 0,
}: ConceptViewProps): ReactNode {
  const [activeTab, setActiveTab] = useState<ConceptTab>(initialTab)
  // Navigating to another concept starts it from the beginning: its explanation. Without this the
  // view would keep, say, the Run tab of the concept you just left, which reads as "nothing happened".
  const shownConceptId = useRef(concept.id)
  const rootRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (shownConceptId.current === concept.id) return
    shownConceptId.current = concept.id
    setActiveTab('read')
    // ...and from its top: the pager or a glossary link would otherwise keep the old page's scroll.
    const root = rootRef.current
    if (root && typeof root.scrollIntoView === 'function') root.scrollIntoView({ block: 'start' })
  }, [concept.id])
  const [cardsExpanded, setCardsExpanded] = useState(false)
  const [neededForOpen, setNeededForOpen] = useState(false)

  // Where you left this page (§16.3 item 10): restore the scroll you came back to once, on open...
  useLayoutEffect(() => {
    if (initialScrollTop <= 0) return
    const frame = requestAnimationFrame(() => {
      const scroller = scrollParentOf(rootRef.current)
      if (scroller) scroller.scrollTop = initialScrollTop
    })
    return () => cancelAnimationFrame(frame)
    // Only on first open: later concept changes start at the top (see the effect above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ...and remember the tab and scroll as you go, per page, on this device.
  const activeTabRef = useRef(activeTab)
  useInsertionEffect(() => { activeTabRef.current = activeTab })
  useEffect(() => {
    const scroller = scrollParentOf(rootRef.current)
    saveConceptPlace(concept.id, { tab: activeTab, scrollTop: scroller?.scrollTop ?? 0 })
  }, [concept.id, activeTab])
  useEffect(() => {
    const scroller = scrollParentOf(rootRef.current)
    if (!scroller) return undefined
    // The save is created here, not during render, so it can read the tab ref when the timer ends (W8).
    const placeSave = createDebouncedSave(PLACE_SAVE_DEBOUNCE_MS, () => {
      saveConceptPlace(concept.id, { tab: activeTabRef.current, scrollTop: scroller.scrollTop })
    })
    const onScroll = () => { placeSave.schedule() }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      void placeSave.flush()
    }
  }, [concept.id])

  const byId = useMemo(() => new Map(pack.concepts.map((item) => [item.id, item] as const)), [pack.concepts])
  // PLAN.md §21: the pager, the position and the step recap stay inside the page's own course.
  const courseId = conceptCourseId(pack, concept)
  const coursePack = useMemo(() => scopePackToCourse(pack, courseId), [pack, courseId])
  const courseConcept = coursePack.concepts.find((item) => item.id === concept.id) ?? concept
  const inFirstCourse = courseId === (packCourses(pack)[0]?.id ?? courseId)
  const neighbors = useMemo(() => conceptNeighbors(coursePack.concepts, concept.id), [coursePack.concepts, concept.id])
  // PLAN.md §21: tooltips only for terms from this page's course or an earlier one, so a software term
  // ("span", "endpoint") never underlines an everyday word on a models page.
  const glossary = useMemo(() => {
    const courseIds = packCourses(pack).map((course) => course.id)
    const rank = (id: string) => courseIds.indexOf(id)
    const here = rank(courseId)
    return (pack.glossary ?? []).filter((entry) => {
      const owner = byId.get(entry.owner)
      return !owner || rank(conceptCourseId(pack, owner)) <= here
    })
  }, [pack, byId, courseId])
  const glossaryLookup = useMemo<GlossaryLookup>(
    () => ({
      entries: new Map((pack.glossary ?? []).map((entry) => [entry.term, entry] as const)),
      titleFor: (id) => byId.get(id)?.title,
      onOpenConcept: onNavigateConcept,
    }),
    [pack.glossary, byId, onNavigateConcept],
  )
  const stepRecap = useMemo(() => stepRecapFor(coursePack.concepts, coursePack.steps, concept.id), [coursePack.concepts, coursePack.steps, concept.id])
  const neededForTitles = useMemo(
    () => neededByChain(byId, concept.id).map((id) => byId.get(id)?.title ?? id),
    [byId, concept.id],
  )

  function goNext() {
    if (neighbors.next) onNavigateConcept(neighbors.next.id)
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === 'ArrowLeft' && neighbors.prev) onNavigateConcept(neighbors.prev.id)
      else if (event.key === 'ArrowRight' && neighbors.next) goNext()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neighbors, onNavigateConcept])

  const isPhone = isPhoneDeviceClass(deviceClass)
  const alreadyKnown = status === 'done' || status === 'mastered'

  return (
    <div className="learn-concept-view" ref={rootRef}>
      <header className="learn-concept-header">
        <div className="learn-concept-header-titles">
          <h2 className="learn-concept-title">{concept.title}</h2>
          <p className="learn-concept-position">{conceptPositionLabel(courseConcept, coursePack.concepts.length)}</p>
          {neededForTitles.length === 0 ? null : isPhone && !neededForOpen ? (
            // On a phone the chain can take three lines above the page (PLAN.md §16.2 item 9): fold it.
            <button type="button" className="button-base learn-concept-needed-for learn-concept-needed-for-toggle" aria-expanded={false} onClick={() => setNeededForOpen(true)}>
              {`Needed for ${neededForTitles.length} ${neededForTitles.length === 1 ? 'page' : 'pages'} ▸`}
            </button>
          ) : (
            <p className="learn-concept-needed-for">{`Needed for: ${neededForTitles.join(' → ')}`}</p>
          )}
        </div>
        <div className="learn-concept-header-actions">
          <div className="learn-concept-pager">
            <TextButton
              className="learn-concept-pager-button"
              labelClassName="learn-concept-pager-title"
              icon={<ChevronLeft data-directional />}
              aria-label={neighbors.prev ? `Previous: ${neighbors.prev.title}` : 'Previous concept'}
              disabled={!neighbors.prev}
              onClick={() => neighbors.prev && onNavigateConcept(neighbors.prev.id)}
            >
              {isPhone ? null : neighbors.prev ? neighbors.prev.title : ''}
            </TextButton>
            <TextButton
              className="learn-concept-pager-button"
              labelClassName="learn-concept-pager-title"
              trailingIcon={<ChevronRight data-directional />}
              aria-label={neighbors.next ? `Next: ${neighbors.next.title}` : 'Next concept'}
              disabled={!neighbors.next}
              onClick={goNext}
            >
              {isPhone ? null : neighbors.next ? neighbors.next.title : ''}
            </TextButton>
          </div>
          {isPhone ? (
            // Native iPhone: the nav bar's ⋯ opens this, so it lives in the fixed top-right anchor
            // other panels use; otherwise its menu hangs off wherever the header happens to be.
            <div className={isNativeIPhone() ? 'native-panel-overflow-anchor' : 'learn-concept-overflow'}>
              <PhoneActionOverflow>
                <PhoneOverflowItem icon={<Eye size={16} />} label="View cards" onClick={() => setCardsExpanded(true)} />
                {onStartQuiz ? <PhoneOverflowItem icon={<CircleHelp size={16} />} label="Quiz me" onClick={onStartQuiz} /> : null}
                <PhoneOverflowItem icon={<GraduationCap size={16} />} label="I already know this" disabled={alreadyKnown} onClick={onMarkKnown} />
              </PhoneActionOverflow>
            </div>
          ) : (
            <>
              {onStartQuiz ? <TextButton onClick={onStartQuiz}>Quiz me</TextButton> : null}
              <TextButton disabled={alreadyKnown} onClick={onMarkKnown}>I already know this</TextButton>
            </>
          )}
        </div>
        {/* The GPT pipeline strip belongs to the first course (PLAN.md §21). */}
        {inFirstCourse ? <PipelineStrip step={concept.step} /> : null}
      </header>

      <ObjectTabs ariaLabel="Concept sections" tabs={conceptTabs} activeTab={activeTab} onChange={setActiveTab} />

      <div className="learn-concept-tab-body">
        {activeTab === 'read' ? (
          <GlossaryContext.Provider value={glossaryLookup}>
            <ConceptReadTab
              concept={concept}
              cards={cards}
              warmUp={warmUp}
              stepRecap={stepRecap}
              glossary={glossary}
              askModel={askModel}
              onSaveExplanation={onSaveExplanation}
              confusion={confusion}
              contrasts={pack.contrasts?.filter((entry) => entry.pages.includes(concept.id))}
              showCardsInline={!isPhone}
              cardsExpanded={cardsExpanded}
              onToggleCardsExpanded={() => setCardsExpanded((current) => !current)}
              onOpenCard={onOpenCard}
            />
          </GlossaryContext.Provider>
        ) : null}
        {activeTab === 'see' ? <ConceptSeeTab concept={concept} pack={pack} /> : null}
        {activeTab === 'run' ? (
          <ConceptRunTab
            concept={concept}
            kernel={kernel}
            notebook={notebook}
            onSaveNotebook={onSaveNotebook}
            isDone={isDone}
            onCompleted={onCompleted}
            onConceptCompleted={onConceptCompleted}
            onSaveMistake={onSaveMistake}
          />
        ) : null}
      </div>

    </div>
  )
}
