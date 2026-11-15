import { useInsertionEffect, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Headphones, Pause, Play, Repeat, SkipBack, SkipForward } from 'lucide-react'
import { TextButton } from '../../components/TextButton'
import { EmptyState, ProgressIndicator } from '../../components/FormAtoms'
import { useWorkspace } from '../../app/contexts/WorkspaceContextHooks'
import { useReadModel } from '../../app/readModel/useReadModel'
import { useReadModelView } from '../../app/readModel/hooks'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { nowDate } from '../../domain/dateKeys'
import type { PackConcept } from '../domain/packTypes'
import { buildWalk, walkLengthsMinutes, type WalkLengthMinutes, type WalkResult } from '../listening/buildWalk'
import { createListeningEventApplier } from '../listening/applyListeningEvents'
import { createListeningEventPorts } from '../listening/listeningEventPorts'
import { createLocalListeningStateStore, type ListeningStateStore } from '../listening/listeningState'
import { loadListeningData, type ListeningData } from '../listening/listeningData'
import { ListeningPlayer, type ListeningPlayerNative } from '../listening/listeningPlayerNative'
import { getBrowserListeningPlayer } from '../listening/macListeningPlayer'
import { queryListeningWalkSources } from '../listening/listeningWalkSources'
import { useListeningSession } from '../listening/useListeningSession'
import { listenedAgo, listeningSpeeds, loadWalkLength, nextListeningSpeed, saveWalkLength, sentenceProgress } from '../listening/listeningScreenModel'
import { chooseListeningResume, type VaultListenedPoint } from '../listening/listeningResume'
import './listening.css'
import { errorMessageOr } from '../../domain/errors.ts'
import { learnDayKey } from '../../domain/learnDayStart'

export interface ListeningScreenProps {
  /** Every concept in the pack (titles, Up next and due cards from any course). */
  concepts: readonly PackConcept[]
  /** The course on screen: where new concepts come from. */
  pathConcepts: readonly PackConcept[]
  onOpenConcept: (id: string) => void
  /** Tests inject these; the app uses the native player on iOS and the renderer player elsewhere. */
  player?: ListeningPlayerNative
  store?: ListeningStateStore
  loadData?: () => Promise<ListeningData>
}

/**
 * Learn's listening mode (docs/learn/listening-mode-design.md): pick a walk length, build a walk
 * (Up next, due cards, new concepts), and play it hands free. On iOS the native plugin plays it (the
 * screen mirrors its state and drains its event log on return); on the Mac the renderer player does.
 * Both are driven through the same `ListeningPlayerNative` interface and `useListeningSession`.
 *
 * "Resume <concept>" continues where listening last got to on any device: this device's own walk when
 * its position is the newest, otherwise a new walk that starts at the synced point on the study.
 */
export default function ListeningScreen({ concepts, pathConcepts, onOpenConcept, player: playerOverride, store: storeOverride, loadData = loadListeningData }: ListeningScreenProps): ReactNode {
  const { objectRepository } = useWorkspace()
  const readModelView = useReadModelView()
  const { primary: readModel } = useReadModel()
  const { workspaceReady } = useVaultSettings()
  const { cardApplyReview, studySetUpNext, studySetListened } = useRecordActions()
  const workspaceRef = useRef({ readModel, workspaceReady })
  useInsertionEffect(() => { workspaceRef.current = { readModel, workspaceReady } })
  const actionsRef = useRef({ cardApplyReview, studySetUpNext, studySetListened })
  useInsertionEffect(() => { actionsRef.current = { cardApplyReview, studySetUpNext, studySetListened } })

  const [player] = useState<ListeningPlayerNative>(() => playerOverride ?? (ListeningPlayer.isAvailable() ? ListeningPlayer : getBrowserListeningPlayer()))
  const [store] = useState<ListeningStateStore>(() => storeOverride ?? createLocalListeningStateStore())
  const [ports] = useState(() => createListeningEventPorts({
    workspace: () => workspaceRef.current,
    objectRepository,
    cardApplyReview: (cardId, grade, todayKey) => actionsRef.current.cardApplyReview(cardId, grade, todayKey),
    studySetUpNext: (input) => actionsRef.current.studySetUpNext(input),
    studySetListened: (input) => actionsRef.current.studySetListened(input),
  }))
  const [applier] = useState(() => createListeningEventApplier(ports, store))
  const session = useListeningSession({ player, store, applier })

  const [data, setData] = useState<ListeningData | null>(null)
  const [dataError, setDataError] = useState('')
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const loaded = await loadData()
        if (!cancelled) setData(loaded)
      } catch (error: unknown) {
        if (!cancelled) setDataError(errorMessageOr(error, 'Unable to load listening data.'))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loadData])

  const [length, setLength] = useState<WalkLengthMinutes>(() => loadWalkLength())
  const [walk, setWalk] = useState<WalkResult | null>(null)
  const [notice, setNotice] = useState('')
  const titleOf = useMemo(() => new Map(concepts.map((concept) => [concept.id, concept.title])), [concepts])
  // Summary counts for the setup view, re-read when a walk starts or ends (it grades and queues).
  // A walk re-queries at start, so it never builds from stale rows.
  const playerStatus = session.state.status
  // eslint-disable-next-line react-hooks/exhaustive-deps -- playerStatus is a refresh trigger, not an input
  const sources = useMemo(() => queryListeningWalkSources(readModelView, learnDayKey()), [readModelView, playerStatus])

  function chooseLength(minutes: WalkLengthMinutes) {
    setLength(minutes)
    saveWalkLength(minutes)
  }

  async function startWalk(startAt?: VaultListenedPoint) {
    if (!data?.spoken) return
    setNotice('')
    const todayKey = learnDayKey()
    const fresh = await resolveReadModelView(workspaceRef.current.readModel, (view) => queryListeningWalkSources(view, todayKey))
    const result = buildWalk({
      ...(startAt ? { startAt: { conceptSlug: startAt.conceptSlug, unitId: startAt.unitId, sentenceIndex: startAt.sentenceIndex } } : {}),
      spoken: data.spoken,
      manifest: data.manifest,
      concepts,
      pathConcepts,
      dueCards: fresh.dueCards,
      conceptCards: fresh.conceptCards,
      upNext: fresh.upNext,
      doneSlugs: fresh.doneSlugs,
      recentSlugs: fresh.recentSlugs,
      lengthMinutes: length,
      now: nowDate(),
    })
    setWalk(result)
    // Concepts with nothing to hear go to Up next as "read later" (once).
    const alreadyReadLater = new Set(fresh.upNext.filter((entry) => entry.readLater).map((entry) => entry.conceptId))
    for (const conceptId of result.readLater) if (!alreadyReadLater.has(conceptId)) void ports.setUpNext(conceptId, { readLater: true })
    if (result.kind === 'program') await session.start(result.program, result.startPosition)
  }

  const resume = chooseListeningResume(session.resumable, sources.resumePoint)
  const resumeTitle = resume ? (resume.kind === 'local' ? resume.title : titleOf.get(resume.point.conceptSlug) ?? resume.point.conceptSlug) : ''
  const resumeAt = resume ? (resume.kind === 'local' ? resume.at : resume.point.at) : null

  function resumeListening() {
    if (resume?.kind === 'local') void session.resume()
    else if (resume?.kind === 'vault') void startWalk(resume.point)
  }

  async function act(name: 'didntGetIt' | 'addToQueue') {
    await session.command(name)
    setNotice(name === 'didntGetIt' ? 'Added to Up next. Its cards come back sooner.' : 'Added to Up next.')
  }

  const { state } = session
  // Poutine is recording (iOS: one audio session per process); the walk waits, paused.
  const blockedNotice = session.blocked ? <p className="learn-listening-notice" role="alert">{session.blocked}</p> : null
  const active = state.status === 'playing' || state.status === 'paused'

  if (dataError) return <div className="screen-content learn-listening"><EmptyState>{dataError}</EmptyState></div>
  if (!data) return <div className="screen-content learn-listening"><ProgressIndicator label="Loading listening…" /></div>

  if (active) {
    const progress = sentenceProgress(session.program, state)
    const quiz = state.awaitingAnswer || state.segmentKind === 'quizFront'
    return (
      <section className="learn-listening" aria-label="Listening">
        <div className="learn-listening-now" aria-live="polite">
          <p className="learn-listening-chapter">{state.chapterTitle ?? 'Listening'}</p>
          <p className="learn-listening-section">{state.awaitingAnswer ? 'Did you get it?' : state.segmentTitle ?? ''}</p>
          {progress ? (
            <>
              <div
                className="learn-listening-progress"
                role="progressbar"
                aria-label="Sentence"
                aria-valuemin={1}
                aria-valuemax={progress.total}
                aria-valuenow={progress.current}
                aria-valuetext={`Sentence ${progress.current} of ${progress.total}`}
              >
                <span className="learn-listening-progress-fill" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
              </div>
              <p className="learn-listening-meta">
                {`Sentence ${progress.current} of ${progress.total} · ${state.chapterKind === 'review' ? 'Review' : 'Chapter'} ${state.chapterIndex + 1} of ${state.chapterCount}`}
                {state.usesSystemVoice ? ' · System voice' : ''}
              </p>
            </>
          ) : null}
        </div>

        {quiz ? (
          <div className="learn-listening-quiz" role="group" aria-label="Answer">
            <TextButton className="flashcard-grade flashcard-grade-good learn-listening-big" onClick={() => void session.command('gotIt')}>Got it</TextButton>
            <TextButton className="flashcard-grade flashcard-grade-again learn-listening-big" onClick={() => void session.command('missedIt')}>Missed it</TextButton>
          </div>
        ) : null}

        <div className="learn-listening-transport" role="group" aria-label="Playback">
          <TextButton className="learn-listening-big" icon={<SkipBack data-directional size={18} />} onClick={() => void session.command('previousTrack')}>Previous</TextButton>
          <TextButton
            className="learn-listening-big"
            icon={state.status === 'playing' ? <Pause size={18} /> : <Play size={18} />}
            onClick={() => void session.command('togglePlayPause')}
          >
            {state.status === 'playing' ? 'Pause' : 'Play'}
          </TextButton>
          <TextButton className="learn-listening-big" icon={<SkipForward data-directional size={18} />} onClick={() => void session.command('nextTrack')}>Next</TextButton>
        </div>

        <div className="learn-listening-actions" role="group" aria-label="Listening actions">
          <TextButton className="learn-listening-big" icon={<Repeat size={18} />} onClick={() => void session.command('repeatSentence')}>Repeat sentence</TextButton>
          <TextButton className="learn-listening-big" onClick={() => void act('didntGetIt')}>Didn't get it</TextButton>
          <TextButton className="learn-listening-big" onClick={() => void act('addToQueue')}>Add to queue</TextButton>
          <TextButton
            className="learn-listening-big"
            title={`Speeds: ${listeningSpeeds.map((speed) => `${speed}×`).join(', ')}`}
            onClick={() => void session.setSpeed(nextListeningSpeed(state.rate))}
          >
            {`Speed ${state.rate}×`}
          </TextButton>
        </div>
        {notice ? <p className="learn-listening-notice" role="status">{notice}</p> : null}
        {blockedNotice}
        <TextButton variant="subtle" className="learn-listening-end" onClick={() => void session.stop()}>End walk</TextButton>
      </section>
    )
  }

  const finished = state.status === 'finished'
  const readLater = walk?.readLater ?? []
  return (
    <section className="learn-listening" aria-label="Listen">
      <h2 className="learn-listening-title"><Headphones size={18} aria-hidden="true" /> Listen</h2>
      {finished ? <p className="learn-listening-notice" role="status">Walk complete. Your answers are saved.</p> : null}
      {blockedNotice}
      {!data.spoken ? (
        <EmptyState>Listening isn't in this build yet: it has no spoken text.</EmptyState>
      ) : (
        <>
          <p className="learn-listening-lede">Hear your Up next, the cards due today and the next new pages, hands free.</p>
          <div className="learn-listening-lengths" role="group" aria-label="Walk length">
            {walkLengthsMinutes.map((minutes) => (
              <TextButton
                key={minutes}
                className={minutes === length ? 'button-selected learn-listening-big' : 'learn-listening-big'}
                aria-pressed={minutes === length}
                onClick={() => chooseLength(minutes)}
              >
                {`${minutes} min`}
              </TextButton>
            ))}
          </div>
          <p className="learn-listening-meta">
            {`${sources.upNext.length} in Up next · ${sources.dueCards.length} card${sources.dueCards.length === 1 ? '' : 's'} due`}
          </p>
          <div className="learn-listening-start">
            <TextButton className="learn-listening-big" icon={<Play size={18} />} disabled={!workspaceReady} onClick={() => void startWalk()}>
              {`Start a ${length} min walk`}
            </TextButton>
            {resume ? (
              <TextButton className="learn-listening-big" disabled={!workspaceReady && resume.kind === 'vault'} onClick={resumeListening}>
                {`Resume ${resumeTitle}`}
              </TextButton>
            ) : null}
          </div>
          {resume && resumeAt ? <p className="learn-listening-meta">{`Last listened ${listenedAgo(resumeAt, nowDate())}`}</p> : null}
          {walk?.kind === 'empty' ? (
            <EmptyState>Nothing to listen to right now: no Up next, no cards due and no new pages with audio.</EmptyState>
          ) : null}
          {readLater.length > 0 ? (
            <div className="learn-listening-read-later">
              <p className="learn-listening-meta">Read later (nothing to hear on these pages):</p>
              <div className="learn-listening-read-later-list">
                {readLater.map((conceptId) => (
                  <TextButton key={conceptId} variant="subtle" onClick={() => onOpenConcept(conceptId)}>{titleOf.get(conceptId) ?? conceptId}</TextButton>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
