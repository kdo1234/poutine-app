import { Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Headphones } from 'lucide-react'
import { preloadableLazy } from '../../components/preloadableLazy'
import { TextButton } from '../../components/TextButton'
import { ObjectTabs } from '../../components/ObjectPanelShared'
import { EmptyState, ProgressIndicator } from '../../components/FormAtoms'
import { useDeviceClass } from '../../app/deviceClassContext'
import { useWorkspace } from '../../app/contexts/WorkspaceContextHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { useDeleteObjectNow } from '../../app/actions/useDeleteObjectNow'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { queryReadModelListRows } from '../../app/readModelListRows'
import { useDueCards } from '../../app/useDueCards'
import { useLazyWorkspaceObject } from '../../app/useLazyWorkspaceObject'
import type { StudyRecord } from '../../domain/types'
import { LearnPackAvailability } from '../pack/LearnPackAvailability'
import { useLearnPack } from '../pack/learnPackStore.ts'
import { studyIdForSlug } from '../domain/studyIds.ts'
import type { MistakeCardDraft } from '../domain/mistakeCards.ts'
import { deriveMasteryState, type MasteryState } from '../domain/mastery.ts'
import { conceptRecall } from '../domain/learnMemory.ts'
import { useLearnCardRowsBySlug } from '../hooks/useLearnCardRows'
import { firstIncompleteConceptId } from '../domain/pathNav.ts'
import { conceptCourseId, courseChoiceValue, openingCourseId, packCourses, resolveCourseId, scopePackToCourse } from '../domain/courses.ts'
import { saveLearnCourseChoice } from '../learnCourseSetting.ts'
import { nowDate } from '../../domain/dateKeys'
import { loadConceptPlace, type ConceptPlace } from '../domain/conceptPlace.ts'
import { useQuickCheckFlow } from '../hooks/useQuickCheckFlow'
import { useLearnModel } from '../hooks/useLearnModel'
import { useConfusionFlags } from '../hooks/useConfusionFlags'
import { hardSpots } from '../domain/hardSpots.ts'
import { rebuildCardDraft, rebuildGrade, rebuildLearnRef } from '../domain/rebuilds.ts'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import { useLearnActions } from '../hooks/useLearnActions'
import { consumeLearnTab, learnTabPending, subscribeLearnTab } from '../../app/learnTabIntent'
import { FlashcardReviewPanel } from '../../components/FlashcardReviewPanel'
import { LearnCodeGraderBridge } from '../context/LearnCodeGraderBridge'
import { LearnCardsTab } from './LearnCardsTab'
import { LearnStatsPanel } from './LearnStatsPanel'
import { getKernelClient } from '../kernel/kernelClient'
import { learnKernelBaseUrl } from '../kernel/kernelBaseUrl'
import { PathView } from './PathView'
import { BrowseView } from './BrowseView'
import { GlossaryView } from './GlossaryView'
import { GptMapView } from './GptMapView'
import { HardSpotsView } from './HardSpotsView'
import { RebuildView } from './RebuildView'
import { ConceptView } from './ConceptView'
import { QuickCheckSheet } from './QuickCheckSheet'
import { ConceptWarmUp } from './ConceptWarmUp'
import './learn.css'
import { useLearnActivity } from '../activity/useLearnActivity'
import { usePathMilestones } from '../hooks/usePathMilestones'
import { CelebrationBurst } from '../feedback/CelebrationBurst'
import { PackLibrary } from './PackLibrary'
import { learnpackIdFor, packCatalog, useInstalledPackIds } from '../pack/installedPacks'
import { appPackCapabilities } from '../pack/appPackCapabilities'
import { learnDayKey } from '../../domain/learnDayStart'
import { openObjectAction } from '../../app/actions/objectActions'

type LearnView = 'path' | 'map' | 'browse' | 'glossary' | 'hard' | 'rebuild' | 'concept' | 'listen' | 'library' | 'review' | 'cards' | 'stats'

type LearnStudyTabId = 'path' | 'review' | 'cards' | 'hard' | 'stats' | 'library'

/** Listening mode (docs/learn/listening-mode-design.md) loads in its own chunk on first use. */
const ListeningScreen = preloadableLazy('ListeningScreen', async () => (await import('./ListeningScreen')).default)

/**
 * Learn utility panel (docs/archive/learn-poutine-facts.md "Custom utility panel").
 * Owns all Learn navigation state locally (Path ⇄ Concept ⇄ Browse) — no
 * App.tsx involvement beyond registering the `learn` utility. On iPhone,
 * Concept is a push within this panel (back returns to wherever it was
 * opened from) rather than a new workspace panel/tab.
 */
export function LearnPanel({ onOpenReview: _onOpenReview }: { onOpenReview: () => void }): ReactNode {
  const { pack, error: packError, retry: retryLearnPack } = useLearnPack()
  const { objectRepository } = useWorkspace()
  const readModel = useReadModelView()
  const activity = useLearnActivity(readModel)
  const installedPacks = useInstalledPackIds(readModel)
  const catalog = packCatalog()
  const { workspaceReady, vaultPath, vaultSettings, setVaultSettings } = useVaultSettings()
  const { studySaveNotebook, cardCreateFromCapture, learnSaveExplanation, learnEnsureCard, cardApplyReview, learnpackInstall } = useRecordActions()
  const deleteObjectWithoutConfirm = useDeleteObjectNow()
  const askModel = useLearnModel()
  const { markKnown, completeProject } = useLearnActions()
  const { navActions } = useNavigation()
  const deviceClass = useDeviceClass()

  // One kernel client for the app session (design §4) — getKernelClient
  // returns the same singleton every call. Python starts loading as soon as
  // Learn opens (PLAN §14.3 S8), so it's ready by the first Run.
  const kernel = getKernelClient(learnKernelBaseUrl)
  useEffect(() => {
    kernel.warmUp()
  }, [kernel])

  const [view, setView] = useState<LearnView>('path')
  const requestedTab = useSyncExternalStore(subscribeLearnTab, learnTabPending, () => null)
  useEffect(() => {
    const tab = consumeLearnTab()
    if (tab) setView(tab)
  }, [requestedTab])
  const studyBySlug = useMemo(() => {
    const map = new Map<string, { state: string; updatedAt: string }>()
    const result = queryReadModelListRows(readModel, { kind: 'study', limit: 500 })
    for (const row of result.rows) map.set(row.slug, { state: row.state, updatedAt: row.updatedAt })
    return map
  }, [readModel])

  // PLAN.md §21: which course Path, Browse, Glossary and Map show. It opens on the one you last worked in,
  // from the vault; a course switched to here shows until the panel closes, and only a choice is saved.
  const [shownCourseId, setShownCourseId] = useState<string | null>(null)
  const openingCourse = useMemo(() => (pack ? openingCourseId(pack, vaultSettings.learnCourseChoice, studyBySlug) : ''), [pack, vaultSettings.learnCourseChoice, studyBySlug])
  const courseId = pack ? resolveCourseId(pack, shownCourseId ?? openingCourse) : ''
  const coursePack = useMemo(() => (pack ? scopePackToCourse(pack, courseId) : null), [pack, courseId])
  const inFirstCourse = !pack || courseId === (packCourses(pack)[0]?.id ?? courseId)
  function selectCourse(id: string) {
    setShownCourseId(id)
    if (id !== openingCourse) {
      const choice = courseChoiceValue(id, nowDate())
      setVaultSettings((current) => ({ ...current, learnCourseChoice: choice }))
      void saveLearnCourseChoice(vaultPath, choice)
    }
    if (view === 'map' && pack && id !== packCourses(pack)[0]?.id) setView('path')
  }
  const [origin, setOrigin] = useState<LearnView>('path')
  const [activeConceptId, setActiveConceptId] = useState<string | null>(null)
  const [activeRebuildId, setActiveRebuildId] = useState<string | null>(null)
  const quickCheck = useQuickCheckFlow()

  // Full `study` record (incl. `notebook`) for the open concept, for the Run
  // tab. The read-model row above only carries `state`/`known` — the
  // notebook body isn't indexed there (design §5 keeps it in the markdown
  // file). Loaded the same way `StudyObjectPanel.tsx` (the other place
  // ConceptView renders) does.
  const activeStudyId = activeConceptId ? studyIdForSlug(activeConceptId) : ''
  const activeStudy = useLazyWorkspaceObject<StudyRecord>(objectRepository, 'study', activeStudyId, {
    enabled: view === 'concept' && Boolean(activeConceptId),
  })
  const activeStudyNotebook = activeStudy.status === 'loaded' ? activeStudy.object.notebook : ''
  const activeStudyDone = activeStudy.status === 'loaded' ? activeStudy.object.state === 'done' : false

  const cardsBySlug = useLearnCardRowsBySlug(readModel, pack)

  const statusFor = useMemo(() => {
    return (conceptId: string): MasteryState => {
      const study = studyBySlug.get(conceptId)
      const cards = cardsBySlug.get(conceptId) ?? []
      return deriveMasteryState(study ? { state: study.state === 'done' ? 'done' : 'in-progress' } : undefined, cards)
    }
  }, [studyBySlug, cardsBySlug])

  // M7: the Path's mastery colour is the mean recall of each concept's cards.
  const recallFor = useMemo(() => {
    const todayKey = learnDayKey()
    return (conceptId: string): number | null => conceptRecall(cardsBySlug.get(conceptId) ?? [], todayKey)
  }, [cardsBySlug])
  const milestoneBurst = usePathMilestones(coursePack, statusFor)
  const milestoneCelebration = <CelebrationBurst burstKey={milestoneBurst.burstKey} kind="step" label={milestoneBurst.milestone?.label} />
  // This vault's setting (STORE-8); the app's copy of its settings follows the choice.
  const confusion = useConfusionFlags()
  const spots = useMemo(
    () => (pack ? hardSpots(pack.concepts, cardsBySlug, learnDayKey()) : []),
    [pack, cardsBySlug],
  )

  // Every due card, the number the sidebar badge shows too (K8; useDueCards). Still loading is not zero.
  const dueCount = useDueCards('all', 1).count
  const dueReviewCount = dueCount.availability === 'ready' ? dueCount.count : null

  /** PLAN.md §16.1 item 4: a mistake becomes a Learn card, linked to its page, due today. */
  async function saveMistake(slug: string, draft: MistakeCardDraft): Promise<boolean> {
    const card = await cardCreateFromCapture({ front: draft.front, back: draft.back, sourceId: studyIdForSlug(slug) })
    return card !== null
  }

  /** PLAN.md §16.1 item 3: save the explanation on the page's explain card, then apply its grade. */
  async function saveExplanation(slug: string, title: string, keyPoints: readonly string[], explanation: string, grade: ReviewGrade): Promise<boolean> {
    const card = await learnSaveExplanation({ slug, title, keyPoints, explanation })
    if (!card) return false
    await cardApplyReview(card.id, grade)
    return true
  }

  /** PLAN.md §17 item 5: a rebuild is "done" once it has its review card. */
  const rebuildDone = (rebuildId: string): boolean => {
    const rebuild = pack?.rebuilds?.find((item) => item.id === rebuildId)
    if (!rebuild) return false
    const learnRef = rebuildLearnRef(rebuild)
    return (cardsBySlug.get(rebuild.owner) ?? []).some((card) => card.learnRef === learnRef)
  }

  /** Creates the rebuild's review card (once) and grades this attempt. */
  async function recordRebuild(rebuildId: string, outcome: { passed: boolean; hintsUsed: number; sawSolution: boolean }): Promise<boolean> {
    const rebuild = pack?.rebuilds?.find((item) => item.id === rebuildId)
    if (!rebuild) return false
    const card = await learnEnsureCard(rebuildCardDraft(rebuild))
    if (!card) return false
    await cardApplyReview(card.id, outcome.passed ? rebuildGrade(outcome.hintsUsed, outcome.sawSolution, rebuild.hints.length) : 'again')
    return true
  }

  /** Set by Continue: the tab and scroll to reopen the page at (PLAN.md §16.3 item 10). */
  const [resumePlace, setResumePlace] = useState<ConceptPlace | null>(null)

  function openConcept(id: string, from: LearnView, place: ConceptPlace | null = null) {
    // A page opened from another course (Hard spots, a glossary link) switches to its course, so Back and
    // the Path match the page. Browsing saves nothing.
    const target = pack?.concepts.find((item) => item.id === id)
    if (pack && target) {
      const targetCourse = conceptCourseId(pack, target)
      if (targetCourse && targetCourse !== courseId) setShownCourseId(targetCourse)
    }
    setOrigin(from)
    setResumePlace(place)
    setActiveConceptId(id)
    setView('concept')
  }

  /**
   * Continue: your place, the next thing to learn. It comes from the study records, so every device
   * agrees and clearing app storage loses nothing; the tab and scroll you left it at are this device's.
   */
  function continueLearning() {
    if (!coursePack) return
    // Within the course on screen (PLAN.md §21).
    const target = firstIncompleteConceptId(coursePack.concepts, statusFor) ?? coursePack.concepts[0]?.id ?? ''
    openConcept(target, 'path', loadConceptPlace(target))
  }

  function backFromConcept() {
    setView(origin)
  }

  const reviewSurface = (
    <LearnCodeGraderBridge>
      <FlashcardReviewPanel initialFilter="all" />
    </LearnCodeGraderBridge>
  )
  const studyTabId: LearnStudyTabId = view === 'review' || view === 'cards' || view === 'stats' || view === 'library' || view === 'hard' ? view : 'path'
  const studyTabs = (
    <ObjectTabs
      ariaLabel="Learn"
      activeTab={studyTabId}
      onChange={(tab) => setView(tab)}
      tabs={[
        { id: 'path', label: 'Path' },
        { id: 'review', label: dueReviewCount == null ? 'Review' : `Review · ${dueReviewCount}` },
        { id: 'cards', label: 'Cards' },
        { id: 'hard', label: 'Mistakes' },
        { id: 'stats', label: 'Stats' },
        { id: 'library', label: 'Library' },
      ]}
    />
  )
  const studyBody = view === 'review'
    ? reviewSurface
    : view === 'cards'
      ? <LearnCardsTab workspaceReady={workspaceReady} />
      : view === 'stats'
        ? <LearnStatsPanel />
        : null
  const library = (
    <PackLibrary
      catalog={catalog}
      installed={installedPacks}
      capabilities={appPackCapabilities()}
      canInstall={workspaceReady}
      onInstall={(manifest) => void learnpackInstall(manifest.id, manifest.version)}
      onUninstall={(packId) => {
        void (async () => {
          if (await deleteObjectWithoutConfirm('learnpack', learnpackIdFor(packId)) === 'deleted') setView('path')
        })()
      }}
    />
  )
  // docs/learn/pack-contract.md §6: Learn shows only installed packs; with none, the library.
  const bundledPackId = catalog[0]?.id
  if (!bundledPackId || !installedPacks.has(bundledPackId)) {
    return (
      <div className="learn-panel">
        {studyTabs}
        {studyBody ?? library}
      </div>
    )
  }

  if (packError || !pack || !coursePack) {
    return <LearnPackAvailability error={packError} onRetry={retryLearnPack} />
  }
  const courses = packCourses(pack)

  if (view === 'concept' && activeConceptId) {
    const concept = pack.concepts.find((item) => item.id === activeConceptId)
    if (!concept) {
      return <div className="screen-content"><EmptyState>Concept not found.</EmptyState></div>
    }
    return (
      <div className="learn-panel learn-feedback-host">
        {milestoneCelebration}
        {/* Every device: Hard spots and Rebuild (PLAN.md §17) send you to a page and back. */}
        <TextButton className="learn-panel-back" onClick={backFromConcept}>
          {`← ${origin === 'browse' ? 'Browse' : origin === 'glossary' ? 'Glossary' : origin === 'map' ? 'Map' : origin === 'hard' ? 'Hard spots' : origin === 'rebuild' ? 'Rebuild' : origin === 'listen' ? 'Listen' : 'Path'}`}
        </TextButton>
        <ConceptView
          pack={pack}
          concept={concept}
          status={statusFor(concept.id)}
          cards={cardsBySlug.get(concept.id) ?? []}
          warmUp={activeStudyDone || statusFor(concept.id) === 'done' || statusFor(concept.id) === 'mastered'
            ? null
            : <ConceptWarmUp key={`warm-up:${concept.id}`} pack={pack} concept={concept} cardsBySlug={cardsBySlug} />}
          deviceClass={deviceClass}
          onNavigateConcept={(id) => setActiveConceptId(id)}
          onStartQuiz={() => quickCheck.start(concept)}
          onMarkKnown={() => void markKnown(concept)}
          onOpenCard={(cardId, mode) => openObjectAction(navActions, { kind: 'card', id: cardId }, mode)}
          kernel={kernel}
          notebook={activeStudyNotebook}
          onSaveNotebook={(markdown) => studySaveNotebook(concept.id, markdown)}
          isDone={activeStudyDone}
          onCompleted={() => void completeProject(concept)}
          // A project concept's exercises all passed: create its cards, then mark it done (above).
          onConceptCompleted={() => {}}
          onSaveMistake={(draft) => saveMistake(concept.id, draft)}
          askModel={askModel}
          onSaveExplanation={(explanation, grade) => saveExplanation(concept.id, concept.title, concept.keyPoints ?? [], explanation, grade)}
          confusion={confusion.ready ? {
            isFlagged: (section, text) => confusion.isFlagged({ slug: concept.id, section, text }),
            onToggle: (section, text) => void confusion.toggle({ slug: concept.id, section, text }),
          } : undefined}
          initialTab={resumePlace?.tab}
          initialScrollTop={resumePlace?.scrollTop}
        />
        {quickCheck.pending ? (
          <QuickCheckSheet
            concept={quickCheck.pending.concept}
            pack={pack}
            saving={quickCheck.saving}
            onFinish={(answers) => void quickCheck.complete(answers)}
            onCancel={quickCheck.cancel}
            onSaveMistake={(draft) => saveMistake(quickCheck.pending!.concept.id, draft)}
          />
        ) : null}
      </div>
    )
  }

  const activeRebuild = view === 'rebuild' && activeRebuildId ? pack.rebuilds?.find((item) => item.id === activeRebuildId) : undefined
  if (activeRebuild) {
    return (
      <div className="learn-panel learn-feedback-host">
        {milestoneCelebration}
        <TextButton className="learn-panel-back" onClick={() => setView('path')}>← Path</TextButton>
        <RebuildView
          pack={pack}
          rebuild={activeRebuild}
          kernel={kernel}
          done={rebuildDone(activeRebuild.id)}
          onOpenConcept={(id) => openConcept(id, 'rebuild')}
          onRecord={(outcome) => recordRebuild(activeRebuild.id, outcome)}
        />
      </div>
    )
  }

  return (
    <div className="learn-panel learn-feedback-host">
      {milestoneCelebration}
      {courses.length > 1 ? (
        <div className="learn-panel-courses" role="group" aria-label="Course">
          {courses.map((course) => (
            <TextButton
              key={course.id}
              className={course.id === courseId ? 'button-selected' : undefined}
              aria-pressed={course.id === courseId}
              title={course.title}
              onClick={() => selectCourse(course.id)}
            >
              {course.short}
            </TextButton>
          ))}
        </div>
      ) : null}
      {studyTabs}
      <div className="learn-panel-nav">
        {inFirstCourse ? <TextButton className={view === 'map' ? 'button-selected' : undefined} onClick={() => setView('map')}>Map</TextButton> : null}
        <TextButton className={view === 'browse' ? 'button-selected' : undefined} onClick={() => setView('browse')}>Browse</TextButton>
        <TextButton className={view === 'glossary' ? 'button-selected' : undefined} onClick={() => setView('glossary')}>Glossary</TextButton>
        <TextButton className={view === 'listen' ? 'button-selected' : undefined} icon={<Headphones size={14} />} onClick={() => setView('listen')}>Listen</TextButton>
      </div>
      {studyBody ? studyBody : view === 'map' && inFirstCourse ? (
        <GptMapView pack={coursePack} statusFor={statusFor} recallFor={recallFor} onSelectConcept={(id) => openConcept(id, 'map')} />
      ) : view === 'browse' ? (
        <BrowseView pack={coursePack} statusFor={statusFor} onSelectConcept={(id) => openConcept(id, 'browse')} />
      ) : view === 'glossary' ? (
        <GlossaryView pack={coursePack} onSelectConcept={(id) => openConcept(id, 'glossary')} />
      ) : view === 'listen' ? (
        <Suspense fallback={<ProgressIndicator label="Loading Listen…" />}>
          <ListeningScreen concepts={pack.concepts} pathConcepts={coursePack.concepts} onOpenConcept={(id) => openConcept(id, 'listen')} />
        </Suspense>
      ) : view === 'library' ? (
        library
      ) : view === 'hard' ? (
        <HardSpotsView
          pack={pack}
          spots={spots}
          flags={confusion.flags}
          onSelectConcept={(id) => openConcept(id, 'hard')}
          onRemoveFlag={(flag) => void confusion.toggle(flag)}
          confusionNote={confusion.noteId ? { id: confusion.noteId, onOpen: (mode) => openObjectAction(navActions, { kind: 'note', id: confusion.noteId! }, mode) } : undefined}
        />
      ) : (
        <PathView
          pack={coursePack}
          course={courses.find((course) => course.id === courseId)}
          statusFor={statusFor}
          recallFor={recallFor}
          dueReviewCount={dueReviewCount}
          activity={activity}
          onContinue={continueLearning}
          onOpenReview={() => setView('review')}
          onOpenHardSpots={() => setView('hard')}
          rebuildDone={rebuildDone}
          onOpenRebuild={(id) => {
            setActiveRebuildId(id)
            setView('rebuild')
          }}
          onSelectConcept={(id) => openConcept(id, 'path')}
        />
      )}
    </div>
  )
}
