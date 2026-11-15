import type { ReactNode } from 'react'
import { fakeObjectRepository } from '../../test/fakeObjectRepository'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type PoutineIndex } from '../../services/sqliteIndex'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import ListeningScreen from './ListeningScreen'
import { WorkspaceInnerProvider } from '../../app/contexts/WorkspaceContextHooks'
import { ReadModelTestProvider } from '../../test/readModelTestClient'
import { VaultSettingsInnerProvider } from '../../app/contexts/VaultSettingsContextHooks'
import { RecordActionsInnerProvider } from '../../app/contexts/RecordActionsContextHooks'
import type { WorkspaceApi } from '../../app/contexts/WorkspaceContextTypes'
import type { VaultSettingsApi } from '../../app/contexts/VaultSettingsContextTypes'
import type { RecordActionsApi } from '../../app/contexts/RecordActionsContextTypes'
import type { PackConcept } from '../domain/packTypes'
import { MemoryStorage } from '../domain/__fixtures__/memoryStorage'
import type { ListeningWalkSources } from '../listening/listeningWalkSources'
import { createListeningEventLog } from '../listening/listeningEventLog'
import { createMacListeningPlayer, type ListeningAudioElement, type ListeningUtterance } from '../listening/macListeningPlayer'
import { createLocalListeningStateStore, emptyListeningState, type ListeningStateStore } from '../listening/listeningState'
import { idleListeningPlayerState, ListeningAudioSessionBusyError, type ListeningPlayerNative, type ListeningPlayerState } from '../listening/listeningPlayerNative'
import type { ListeningData } from '../listening/listeningData'
import type { LearnSpokenFile, ListeningEvent, ListeningProgram } from '../listening/types'
import { pushToMapList } from '../../domain/mapList'
import { at } from '../../test/at';

let sources: ListeningWalkSources
vi.mock('../listening/listeningWalkSources', () => ({
  queryListeningWalkSources: () => sources,
}))
// The read model is exercised for real elsewhere; here every card id is indexed (the review reads its file).
vi.mock('../../app/readModelListRows', () => ({
  queryReadModelListRows: () => ({ rows: [], totalCount: 0, error: '' }),
}))
vi.mock('../../services/readModel/indexPresence', () => ({
  indexHasObject: async (_reader: unknown, kind: string) => kind === 'card' ? true : false,
}))

const concepts = [
  { id: 'softmax', title: 'Softmax', order: 1 },
  { id: 'bpe', title: 'BPE', order: 2 },
] as unknown as PackConcept[]

const spoken: LearnSpokenFile = {
  format: 'poutine.learn_spoken.v1',
  scriptRulesVersion: '1',
  units: {
    'section:softmax:sentence': { sourceHash: 'a', sentences: ['Softmax turns scores into probabilities.', 'They add up to one.'] },
    'section:softmax:how': { sourceHash: 'b', sentences: ['Exponentiate, then divide by the sum.'] },
    'card:softmax#0:front': { sourceHash: 'c', sentences: ['What do the outputs add up to?'] },
    'card:softmax#0:back': { sourceHash: 'd', sentences: ['One.'] },
  },
}

function emptySources(patch: Partial<ListeningWalkSources> = {}): ListeningWalkSources {
  return { dueCards: [], conceptCards: new Map(), upNext: [], doneSlugs: new Set(), recentSlugs: [], resumePoint: null, error: '', ...patch }
}

function memoryStorage() {
  const items = new Map<string, string>()
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }
}

/** The real Mac player over fake audio and speech. */
function macPlayer() {
  const audio: ListeningAudioElement & { fire(type: string): void } = {
    src: '',
    currentTime: 0,
    playbackRate: 1,
    preservesPitch: false,
    play: () => Promise.resolve(),
    pause: () => undefined,
    removeAttribute: () => undefined,
    load: () => undefined,
    listeners: new Map<string, Array<() => void>>(),
    addEventListener(type: string, listener: () => void) {
      const map = (this as unknown as { listeners: Map<string, Array<() => void>> }).listeners
      pushToMapList(map, type, listener)
    },
    fire(type: string) {
      for (const listener of (this as unknown as { listeners: Map<string, Array<() => void>> }).listeners.get(type) ?? []) listener()
    },
  } as unknown as ListeningAudioElement & { fire(type: string): void }
  const spokenQueue: ListeningUtterance[] = []
  const keepAwake = vi.fn()
  const player = createMacListeningPlayer({
    createAudio: () => audio,
    speech: { speak: (utterance) => void spokenQueue.push(utterance), cancel: () => void spokenQueue.splice(0) },
    createUtterance: () => ({ rate: 1, onstart: null, onend: null, onerror: null }),
    mediaSession: null,
    createMetadata: () => null,
    keepAwake,
    eventLog: createListeningEventLog(null),
    now: () => Date.now(),
    setInterval: () => 0,
    clearInterval: () => undefined,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  })
  return { player, audio, spokenQueue, keepAwake }
}

// A real (empty) read model: it confirms no study exists yet, so an absent
// study file (a read error, as the real repository reports it) is new.
let emptyIndex: PoutineIndex
beforeAll(async () => {
  emptyIndex = await createSqliteIndex()
})

function renderScreen(options: { player: ListeningPlayerNative; data?: ListeningData; cardApplyReview?: ReturnType<typeof vi.fn>; studySetUpNext?: ReturnType<typeof vi.fn>; studySetListened?: ReturnType<typeof vi.fn>; onOpenConcept?: (id: string) => void; store?: ListeningStateStore }): { cardApplyReview: ReturnType<typeof vi.fn>; studySetUpNext: ReturnType<typeof vi.fn>; studySetListened: ReturnType<typeof vi.fn> } {
  const cardApplyReview = options.cardApplyReview ?? vi.fn(async (cardId: string) => ({ id: cardId }))
  const studySetUpNext = options.studySetUpNext ?? vi.fn(async () => ({ id: 'study_softmax' }))
  const studySetListened = options.studySetListened ?? vi.fn(async () => ({ id: 'study_softmax' }))
  // No study saved yet: the shared fake answers an absent file like the real repository (a read error).
  const objectRepository = fakeObjectRepository()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ReadModelTestProvider index={emptyIndex}>
      <WorkspaceInnerProvider value={{ objectRepository } as unknown as WorkspaceApi}>
        <VaultSettingsInnerProvider value={{ workspaceReady: true } as unknown as VaultSettingsApi}>
          <RecordActionsInnerProvider value={{ cardApplyReview, studySetUpNext, studySetListened } as unknown as RecordActionsApi}>{children}</RecordActionsInnerProvider>
        </VaultSettingsInnerProvider>
      </WorkspaceInnerProvider>
    </ReadModelTestProvider>
  )
  render(
    <ListeningScreen
      concepts={concepts}
      pathConcepts={concepts}
      onOpenConcept={options.onOpenConcept ?? vi.fn()}
      player={options.player}
      store={options.store ?? createLocalListeningStateStore(memoryStorage())}
      loadData={() => Promise.resolve(options.data ?? { spoken, manifest: null })}
    />,
    { wrapper },
  )
  return { cardApplyReview, studySetUpNext, studySetListened }
}

describe('ListeningScreen', () => {
  beforeEach(() => {
    sources = emptySources()
    vi.stubGlobal('localStorage', new MemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('offers 15 / 30 / 45 minute walks and remembers the choice in the start button', async () => {
    const user = userEvent.setup()
    renderScreen({ player: macPlayer().player })
    const group = await screen.findByRole('group', { name: 'Walk length' })
    expect(Array.from(group.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['15 min', '30 min', '45 min'])
    await user.click(screen.getByRole('button', { name: '30 min' }))
    expect(screen.getByRole('button', { name: '30 min' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Start a 30 min walk' })).toBeEnabled()
  })

  it('plays a walk on the Mac player and shows the concept, section and sentence progress', async () => {
    const user = userEvent.setup()
    const { player, keepAwake } = macPlayer()
    renderScreen({ player })
    await user.click(await screen.findByRole('button', { name: /Start a 15 min walk/u }))
    expect(await screen.findByText('Softmax — In one sentence')).toBeInTheDocument()
    expect(screen.getByText('Softmax', { selector: '.learn-listening-chapter' })).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Sentence' })).toHaveAttribute('aria-valuetext', 'Sentence 1 of 2')
    expect(screen.getByText(/System voice/u)).toBeInTheDocument() // no manifest: every unit is read by the system voice
    expect(keepAwake).toHaveBeenLastCalledWith(true)
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    expect(keepAwake).toHaveBeenLastCalledWith(false)
  })

  it('shows Got it / Missed it for a card and grades it through cardApplyReview (Got it = Good)', async () => {
    const user = userEvent.setup()
    sources = emptySources({ dueCards: [{ id: 'card_sm', learnRef: 'softmax#0' }], doneSlugs: new Set(['softmax', 'bpe']) })
    const { cardApplyReview } = renderScreen({ player: macPlayer().player })
    await user.click(await screen.findByRole('button', { name: /Start a 15 min walk/u }))
    expect(await screen.findByRole('group', { name: 'Answer' })).toBeInTheDocument()
    expect(screen.getByText('Review: Softmax', { selector: '.learn-listening-chapter' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledTimes(1))
    expect(at(cardApplyReview.mock.calls, 0)[0]).toBe('card_sm')
    expect(at(cardApplyReview.mock.calls, 0)[1]).toBe('good')
  })

  it("Didn't get it queues the concept and says so", async () => {
    const user = userEvent.setup()
    const { studySetUpNext } = renderScreen({ player: macPlayer().player })
    await user.click(await screen.findByRole('button', { name: /Start a 15 min walk/u }))
    await user.click(await screen.findByRole('button', { name: "Didn't get it" }))
    expect(await screen.findByText('Added to Up next. Its cards come back sooner.')).toBeInTheDocument()
    await waitFor(() => expect(studySetUpNext).toHaveBeenCalledWith({ slug: 'softmax', existing: null, upNext: { readLater: false } }))
  })

  it('lists concepts with nothing to hear as read later and marks them in Up next', async () => {
    const user = userEvent.setup()
    const onOpenConcept = vi.fn()
    const { studySetUpNext } = renderScreen({ player: macPlayer().player, onOpenConcept })
    await user.click(await screen.findByRole('button', { name: /Start a 15 min walk/u }))
    await user.click(await screen.findByRole('button', { name: 'End walk' }))
    await user.click(await screen.findByRole('button', { name: 'BPE' }))
    expect(onOpenConcept).toHaveBeenCalledWith('bpe')
    expect(studySetUpNext).toHaveBeenCalledWith({ slug: 'bpe', existing: null, upNext: { readLater: true } })
  })

  it('says when there is nothing to listen to instead of playing silence', async () => {
    const user = userEvent.setup()
    const player = macPlayer().player
    const load = vi.spyOn(player, 'load')
    sources = emptySources({ doneSlugs: new Set(['softmax', 'bpe']) })
    renderScreen({ player, data: { spoken: { ...spoken, units: {} as LearnSpokenFile['units'] }, manifest: null } })
    await user.click(await screen.findByRole('button', { name: /Start a 15 min walk/u }))
    expect(await screen.findByText(/Nothing to listen to right now/u)).toBeInTheDocument()
    expect(load).not.toHaveBeenCalled()
  })

  it('explains a build without spoken text', async () => {
    renderScreen({ player: macPlayer().player, data: { spoken: null, manifest: null } })
    expect(await screen.findByText(/no spoken text/u)).toBeInTheDocument()
  })

  it('on iOS mirrors the native player and drains its event log on open and on returning to the foreground', async () => {
    const playing: ListeningPlayerState = { ...idleListeningPlayerState, status: 'playing', programId: 'native_program', chapterCount: 3, chapterTitle: 'Attention', chapterKind: 'concept', segmentTitle: 'Attention — How it works', segmentKind: 'speech' }
    const logged: ListeningEvent[] = [{ id: 'ev1', at: '2026-10-04T12:00:00.000Z', type: 'graded', cardId: 'card_x', result: 'missedIt' }]
    const native: ListeningPlayerNative = {
      isAvailable: () => true,
      load: vi.fn(async () => playing),
      command: vi.fn(async () => playing),
      setSpeed: vi.fn(async () => playing),
      state: vi.fn(async () => playing),
      drainEvents: vi.fn(async () => logged.splice(0)),
      unload: vi.fn(async () => ({ ...idleListeningPlayerState })),
      onStateChange: vi.fn(async () => () => undefined),
    }
    const { cardApplyReview } = renderScreen({ player: native })
    expect(await screen.findByText('Attention — How it works')).toBeInTheDocument()
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledTimes(1))
    expect(at(cardApplyReview.mock.calls, 0)[1]).toBe('again')

    logged.push({ id: 'ev2', at: '2026-10-04T12:05:00.000Z', type: 'graded', cardId: 'card_y', result: 'gotIt' }, { id: 'ev1', at: '2026-10-04T12:00:00.000Z', type: 'graded', cardId: 'card_x', result: 'missedIt' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledTimes(2)) // ev1 again is skipped
    expect(at(cardApplyReview.mock.calls, 1)[1]).toBe('good')

    await userEvent.setup().click(screen.getByRole('button', { name: 'Next' }))
    expect(native.command).toHaveBeenCalledWith('nextTrack')
  })

  it('on iOS says why a walk does not play while Poutine records, and clears it once one plays', async () => {
    const paused: ListeningPlayerState = { ...idleListeningPlayerState, status: 'paused', programId: 'native_program', chapterCount: 3, chapterTitle: 'Attention', chapterKind: 'concept', segmentTitle: 'Attention — How it works', segmentKind: 'speech' }
    const busy = new ListeningAudioSessionBusyError('Poutine is recording. Stop the recording to listen.')
    const native: ListeningPlayerNative = {
      isAvailable: () => true,
      load: vi.fn(async () => paused),
      command: vi.fn(async (): Promise<ListeningPlayerState> => { throw busy }),
      setSpeed: vi.fn(async () => paused),
      state: vi.fn(async () => paused),
      drainEvents: vi.fn(async () => []),
      unload: vi.fn(async () => ({ ...idleListeningPlayerState })),
      onStateChange: vi.fn(async () => () => undefined),
    }
    renderScreen({ player: native })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Play' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Poutine is recording. Stop the recording to listen.')
    expect(screen.getByText('Attention — How it works')).toBeInTheDocument()
    vi.mocked(native.command).mockResolvedValueOnce({ ...paused, status: 'playing' })
    await user.click(screen.getByRole('button', { name: 'Play' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  describe('Resume (synced across devices)', () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
    const localProgram: ListeningProgram = {
      format: 'poutine.listening_program.v1',
      id: 'lprog_this_device',
      createdAt: hoursAgo(3),
      chapters: [{
        id: 'concept:bpe',
        kind: 'concept',
        conceptSlug: 'bpe',
        title: 'BPE',
        segments: [{ unitId: 'section:bpe:how', kind: 'speech', conceptSlug: 'bpe', title: 'BPE — How it works', file: null, sentences: ['One.', 'Two.'], sentenceOffsetsMs: [], durationMs: 2000 }],
      }],
    }

    it('offers the concept last listened to on any device, with when, and starts a walk there', async () => {
      const user = userEvent.setup()
      const player = macPlayer().player
      const load = vi.spyOn(player, 'load')
      sources = emptySources({ resumePoint: { conceptSlug: 'softmax', unitId: 'section:softmax:how', sentenceIndex: 0, at: hoursAgo(2) } })
      renderScreen({ player })
      const button = await screen.findByRole('button', { name: 'Resume Softmax' })
      expect(screen.getByText('Last listened 2 hours ago')).toBeInTheDocument()
      await user.click(button)
      await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
      const [program, , options] = at(load.mock.calls, 0)
      expect(at(program.chapters, 0).id).toBe('concept:softmax')
      expect(options?.resume).toEqual({ programId: program.id, chapterIndex: 0, segmentIndex: 1, sentenceIndex: 0 })
      expect(await screen.findByText('Softmax — How it works')).toBeInTheDocument()
    })

    it("prefers this device's own walk when its position is newer than the synced one", async () => {
      const user = userEvent.setup()
      const player = macPlayer().player
      const load = vi.spyOn(player, 'load')
      const store = createLocalListeningStateStore(memoryStorage())
      const position = { programId: localProgram.id, chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1 }
      store.save({ ...emptyListeningState(), program: localProgram, position, positionAt: hoursAgo(1) })
      sources = emptySources({ resumePoint: { conceptSlug: 'softmax', unitId: 'section:softmax:how', sentenceIndex: 0, at: hoursAgo(2) } })
      renderScreen({ player, store })
      await user.click(await screen.findByRole('button', { name: 'Resume BPE' }))
      await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
      expect(at(load.mock.calls, 0)[0].id).toBe('lprog_this_device')
      expect(at(load.mock.calls, 0)[2]?.resume).toEqual(position)
    })

    it('writes where listening got to on the study when the walk is paused', async () => {
      const program: ListeningProgram = { ...localProgram, id: 'native_program' }
      const playing: ListeningPlayerState = { ...idleListeningPlayerState, status: 'playing', programId: program.id, chapterCount: 1, chapterTitle: 'BPE', chapterKind: 'concept', segmentTitle: 'BPE — How it works', segmentKind: 'speech' }
      let listener: ((state: ListeningPlayerState) => void) | null = null
      const logged: ListeningEvent[] = [{ id: 'pos_1', at: '2026-10-04T12:00:20.000Z', type: 'position', position: { programId: program.id, chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1 } }]
      const native: ListeningPlayerNative = {
        isAvailable: () => true,
        load: vi.fn(async () => playing),
        command: vi.fn(async () => playing),
        setSpeed: vi.fn(async () => playing),
        state: vi.fn(async () => playing),
        drainEvents: vi.fn(async () => logged.splice(0)),
        unload: vi.fn(async () => ({ ...idleListeningPlayerState })),
        onStateChange: vi.fn(async (next: (state: ListeningPlayerState) => void) => {
          listener = next
          return () => undefined
        }),
      }
      const store = createLocalListeningStateStore(memoryStorage())
      // Written 15 s before this position, in the same chapter: the position alone is not due yet.
      store.save({ ...emptyListeningState(), program, listenedWritten: { at: '2026-10-04T12:00:05.000Z', programId: program.id, chapterIndex: 0 } })
      const { studySetListened } = renderScreen({ player: native, store })
      expect(await screen.findByText('BPE — How it works')).toBeInTheDocument()
      await waitFor(() => expect(store.load().positionAt).toBe('2026-10-04T12:00:20.000Z'))
      expect(studySetListened).not.toHaveBeenCalled()

      await act(async () => {
        listener?.({ ...playing, status: 'paused' })
      })
      await waitFor(() => expect(studySetListened).toHaveBeenCalledTimes(1))
      expect(studySetListened).toHaveBeenCalledWith({ slug: 'bpe', existing: null, listened: { at: '2026-10-04T12:00:20.000Z', unitId: 'section:bpe:how', sentenceIndex: 1 } })
    })
  })
})
