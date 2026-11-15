import type { ReactNode } from 'react'
import { objectActionSpies } from '../../test/objectActions.testkit'
import { fakeObjectRepository } from '../../test/fakeObjectRepository'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LearnPanel } from './LearnPanel'
import { KernelClient } from '../kernel/kernelClient'
import { testPack } from './__fixtures__/testPack.ts'
import type { LearnPack } from '../domain/packTypes.ts'
import { WorkspaceInnerProvider } from '../../app/contexts/WorkspaceContextHooks'
import { VaultSettingsInnerProvider } from '../../app/contexts/VaultSettingsContextHooks'
import { RecordActionsInnerProvider } from '../../app/contexts/RecordActionsContextHooks'
import { NavigationInnerProvider } from '../../app/contexts/NavigationContextHooks'
import { DeviceClassContext } from '../../app/deviceClassContext'
import type { WorkspaceApi } from '../../app/contexts/WorkspaceContextTypes'
import type { VaultSettingsApi } from '../../app/contexts/VaultSettingsContextTypes'
import type { RecordActionsApi } from '../../app/contexts/RecordActionsContextTypes'
import type { NavigationApi } from '../../app/contexts/NavigationContextTypes'
import { MemoryStorage } from '../domain/__fixtures__/memoryStorage'
import { at } from '../../test/at';
import { defaultVaultSettings, type VaultSettings } from '../../services/vaultSettings'

let currentPack: LearnPack | null = testPack
let currentPackError = ''
const retryLearnPack = vi.fn()
vi.mock('../pack/learnPackStore.ts', () => ({
  useLearnPack: () => ({ pack: currentPackError ? null : currentPack, error: currentPackError, retry: retryLearnPack }),
}))

// Avoid pulling in the real SQLite-backed read model for this presentational/wiring test — LearnPanel's queries
// are exercised for real by src/app/readModelListRows.test.ts and
// src/app/flashcardReviewModel.test.ts.
let readModelRowsByKind: Record<string, unknown[]> = {}
const learnpackInstall = vi.fn().mockResolvedValue(null)
const deleteObjectWithoutConfirm = vi.fn()
vi.mock('../../app/actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => deleteObjectWithoutConfirm }))
vi.mock('../../app/readModelListRows', () => ({
  queryReadModelListRows: (_index: unknown, query: { kind: string; filters?: { sourceId?: string } }) => {
    // The bundled pack counts as installed unless a test says otherwise (docs/learn/pack-contract.md §6).
    const rows = readModelRowsByKind[query.kind] ?? (query.kind === 'learnpack' ? [{ packId: 'ai' }] : [])
    const filtered = (query.filters?.sourceId
      ? rows.filter((row) => (row as { sourceId?: string }).sourceId === query.filters?.sourceId)
      : rows
    ).map((row) => ({ updatedAt: '', ...(row as object) }))
    return { rows: filtered, totalCount: filtered.length, error: '' }
  },
}))
// Listening mode loads lazily; its own tests cover the screen (ListeningScreen.test.tsx).
vi.mock('./ListeningScreen', () => ({
  default: ({ concepts, onOpenConcept }: { concepts: Array<{ id: string }>; onOpenConcept: (id: string) => void }) => (
    <button type="button" onClick={() => onOpenConcept(at(concepts, 0).id)}>{`Listening screen (${concepts.length} concepts)`}</button>
  ),
}))
vi.mock('../../app/flashcardReviewModel', () => ({
  queryDueCardRows: () => ({ rows: [], totalCount: 0, error: '' }),
  queryDueCardCount: () => ({ availability: 'ready', count: 0 }),
  queryPracticeCardRows: () => ({ rows: [], error: '' }),
  queryCardsDueOn: () => ({ totalCount: 0, error: '' }),
}))

// LearnPanel loads the active concept's full `study` record (for the Run
// tab's notebook body) via `objectRepository.getObjectResult`. No study is
// saved in these tests: the shared fake answers the absent file the way the
// real repository does (a read error, not "missing").
const objectRepository = fakeObjectRepository()

const patchVaultSettings = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock('../../services/vaultSettingsWrite', () => ({ patchVaultSettings }))
let vaultSettings: VaultSettings = defaultVaultSettings
const setVaultSettings = vi.fn()

function TestProviders({
  children,
  studyMarkKnown,
  learnEnsureCardsForConcept = vi.fn().mockResolvedValue([]),
  studyMarkDone = vi.fn().mockResolvedValue(null),
  cardApplyReview = vi.fn().mockResolvedValue(null),
  workspaceReady = true,
}: {
  children: ReactNode
  studyMarkKnown: (slug: string) => Promise<null>
  learnEnsureCardsForConcept?: (concept: unknown) => Promise<unknown[]>
  studyMarkDone?: (slug: string) => Promise<null>
  cardApplyReview?: (record: unknown, grade: unknown) => Promise<null>
  workspaceReady?: boolean
}) {
  return (
    <WorkspaceInnerProvider value={{ objectRepository } as unknown as WorkspaceApi}>
      <VaultSettingsInnerProvider value={{ workspaceReady, vaultPath: '/vault', vaultSettings, setVaultSettings } as unknown as VaultSettingsApi}>
        <RecordActionsInnerProvider
          value={{ studyMarkKnown, learnEnsureCardsForConcept, studyMarkDone, cardApplyReview, studySaveNotebook: vi.fn(), learnpackInstall } as unknown as RecordActionsApi}
        >
          <NavigationInnerProvider value={{ navActions: objectActionSpies().navActions } as unknown as NavigationApi}>
            <DeviceClassContext.Provider value="mac">{children}</DeviceClassContext.Provider>
          </NavigationInnerProvider>
        </RecordActionsInnerProvider>
      </VaultSettingsInnerProvider>
    </WorkspaceInnerProvider>
  )
}

describe('LearnPanel', () => {
  beforeEach(() => {
    readModelRowsByKind = {}
    currentPack = testPack
    currentPackError = ''
    retryLearnPack.mockClear()
    vaultSettings = defaultVaultSettings
    patchVaultSettings.mockClear()
    setVaultSettings.mockClear()
  })

  // The warm-up strip and the "Don't confuse" callout are both keyed by the concept so they reset
  // per page, and both render in the Read tab's body: an unfinished page with a contrast pair
  // ("parameter" in the real pack) gave React two children with the same key.
  it('opens an unfinished page with a contrast pair without duplicate React keys', async () => {
    currentPack = {
      ...testPack,
      contrasts: [{ id: 'softmax-vs-argmax', a: 'softmax', b: 'argmax', pages: ['softmax'], owner: 'softmax', question: 'Which one is smooth?', answer: 'Softmax.' }],
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const user = userEvent.setup()
      render(
        <TestProviders studyMarkKnown={vi.fn()}>
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      await user.click(await screen.findByText('Softmax'))
      expect(await screen.findByRole('region', { name: "Don't confuse" })).toBeInTheDocument()
      const duplicateKeys = consoleError.mock.calls.filter((call) => String(call[0]).includes('two children with the same key'))
      expect(duplicateKeys).toEqual([])
    } finally {
      consoleError.mockRestore()
    }
  })

  it('opens listening mode from the Listen action, and a page opened from it goes back to Listen', async () => {
    const user = userEvent.setup()
    render(
      <TestProviders studyMarkKnown={vi.fn()}>
        <LearnPanel onOpenReview={vi.fn()} />
      </TestProviders>,
    )
    await user.click(await screen.findByRole('button', { name: 'Listen' }))
    await user.click(await screen.findByRole('button', { name: `Listening screen (${testPack.concepts.length} concepts)` }))
    expect(await screen.findByRole('button', { name: '← Listen' })).toBeInTheDocument()
  })

  it('browsing a concept writes nothing: no study record, no sync traffic', async () => {
    const user = userEvent.setup()
    const studyMarkKnown = vi.fn()
    render(
      <TestProviders studyMarkKnown={studyMarkKnown}>
        <LearnPanel onOpenReview={vi.fn()} />
      </TestProviders>,
    )
    await user.click(await screen.findByText('Softmax'))
    expect(await screen.findByRole('heading', { name: 'Softmax', level: 2 })).toBeInTheDocument()
    expect(studyMarkKnown).not.toHaveBeenCalled()
  })

  describe('which course opens follows the vault (2026-11-01)', () => {
    const course = (id: string, short: string) => ({ id, title: short, short, blurb: '', stepBase: 0, phaseBase: 0 })
    const renderPanel = () => render(
      <TestProviders studyMarkKnown={vi.fn()}>
        <LearnPanel onOpenReview={vi.fn()} />
      </TestProviders>,
    )
    const courseButton = (name: string) => screen.findByRole('button', { name, pressed: true })

    beforeEach(() => {
      currentPack = {
        ...testPack,
        courses: [course('models', 'Models'), course('hardware', 'Hardware')],
        concepts: testPack.concepts.map((concept) => ({ ...concept, course: concept.id === 'attention' ? 'hardware' : 'models' })),
      }
    })

    it('opens the course of the newest study record, with nothing on the device', async () => {
      readModelRowsByKind = { study: [{ slug: 'attention', state: 'in-progress', updatedAt: '2026-11-01T10:00:00.000Z' }, { slug: 'softmax', state: 'done', updatedAt: '2026-11-01T09:00:00.000Z' }] }
      renderPanel()
      expect(await courseButton('Hardware')).toBeInTheDocument()
      expect(patchVaultSettings).toHaveBeenCalledTimes(0)
    })

    it('opens a course chosen with no study record yet', async () => {
      vaultSettings = { ...defaultVaultSettings, learnCourseChoice: '2026-11-01T10:00:00.000Z hardware' }
      renderPanel()
      expect(await courseButton('Hardware')).toBeInTheDocument()
    })

    it('never reads the device key it used to keep', async () => {
      const storage = new MemoryStorage()
      storage.setItem('poutine.learn.course.v1', 'hardware')
      vi.stubGlobal('localStorage', storage)
      try {
        renderPanel()
        expect(await courseButton('Models')).toBeInTheDocument()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('choosing a course writes it to the vault settings once, with its clock', async () => {
      const user = userEvent.setup()
      renderPanel()
      await user.click(await screen.findByRole('button', { name: 'Hardware', pressed: false }))
      expect(await courseButton('Hardware')).toBeInTheDocument()
      expect(patchVaultSettings).toHaveBeenCalledTimes(1)
      const [root, patch] = patchVaultSettings.mock.calls[0] as [string, { learnCourseChoice: string }]
      expect(root).toBe('/vault')
      expect(patch.learnCourseChoice).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z hardware$/u)
      // The app's copy follows, so a later save of the other settings can't put the old choice back.
      const update = setVaultSettings.mock.calls[0]?.[0] as (current: VaultSettings) => VaultSettings
      expect(update(defaultVaultSettings).learnCourseChoice).toBe(patch.learnCourseChoice)
    })

    it('choosing the course it opened on writes nothing', async () => {
      const user = userEvent.setup()
      renderPanel()
      await user.click(await courseButton('Models'))
      expect(await courseButton('Models')).toBeInTheDocument()
      expect(patchVaultSettings).toHaveBeenCalledTimes(0)
      expect(setVaultSettings).toHaveBeenCalledTimes(0)
    })

    it('a page opened from another course shows that course and saves nothing', async () => {
      const user = userEvent.setup()
      // The Listening fake opens the pack's first page, Softmax, here in the second course.
      currentPack = { ...testPack, courses: [course('models', 'Models'), course('hardware', 'Hardware')], concepts: testPack.concepts.map((concept) => ({ ...concept, course: concept.id === 'softmax' ? 'hardware' : 'models' })) }
      renderPanel()
      await user.click(await screen.findByRole('button', { name: 'Listen' }))
      await user.click(await screen.findByText(/^Listening screen/u))
      await user.click(await screen.findByRole('button', { name: '← Listen' }))
      expect(await courseButton('Hardware')).toBeInTheDocument()
      expect(patchVaultSettings).toHaveBeenCalledTimes(0)
      expect(setVaultSettings).toHaveBeenCalledTimes(0)
    })

    it('a save that fails keeps the course on screen', async () => {
      patchVaultSettings.mockRejectedValueOnce(new Error('disk full'))
      const user = userEvent.setup()
      renderPanel()
      await user.click(await screen.findByRole('button', { name: 'Hardware', pressed: false }))
      expect(await courseButton('Hardware')).toBeInTheDocument()
    })
  })

  it('calls studyMarkKnown for "I already know this"', async () => {
    const user = userEvent.setup()
    const studyMarkKnown = vi.fn().mockResolvedValue(null)
    render(
      <TestProviders studyMarkKnown={studyMarkKnown}>
        <LearnPanel onOpenReview={vi.fn()} />
      </TestProviders>,
    )
    await user.click(await screen.findByText('Softmax'))
    await user.click(await screen.findByRole('button', { name: 'I already know this' }))
    expect(studyMarkKnown).toHaveBeenCalledWith('softmax')
  })

  it('opens review inside Learn from the Path view', async () => {
    const user = userEvent.setup()
    render(
      <TestProviders studyMarkKnown={vi.fn()}>
        <LearnPanel onOpenReview={vi.fn()} />
      </TestProviders>,
    )
    await user.click(await screen.findByText(/Review · \d+ due/))
    expect(await screen.findByRole('button', { name: 'Start review' })).toBeInTheDocument()
  })

  describe('mastery status', () => {
    it('shows "mastered" in Path view once done with every Learn card interval >= 21 days, and "done" otherwise', async () => {
      readModelRowsByKind = {
        study: [
          { slug: 'softmax', state: 'done' },
          { slug: 'matmul', state: 'done' },
        ],
        card: [
          { id: 'c1', front: 'f', back: 'b', intervalDays: 30, sourceId: 'study_softmax' },
          { id: 'c2', front: 'f2', back: 'b2', intervalDays: 5, sourceId: 'study_matmul' },
        ],
      }
      render(
        <TestProviders studyMarkKnown={vi.fn()}>
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      const softmaxDot = (await screen.findByText('Softmax')).closest('button')?.querySelector('.learn-status-dot')
      const matmulDot = (await screen.findByText('Matrix multiplication')).closest('button')?.querySelector('.learn-status-dot')
      expect(softmaxDot).toHaveClass('learn-status-dot-mastered')
      expect(matmulDot).toHaveClass('learn-status-dot-done')
    })
  })

  describe('quiz (an explicit action, never triggered by navigating)', () => {
    async function openSoftmax(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByText('Softmax'))
    }

    it('the pager navigates without quizzing; "Quiz me" opens the sheet', async () => {
      const user = userEvent.setup()
      const learnEnsureCardsForConcept = vi.fn().mockResolvedValue([])
      const studyMarkDone = vi.fn().mockResolvedValue(null)
      render(
        <TestProviders
         
          studyMarkKnown={vi.fn()}
          learnEnsureCardsForConcept={learnEnsureCardsForConcept}
          studyMarkDone={studyMarkDone}
        >
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      await openSoftmax(user)
      await user.click(await screen.findByRole('button', { name: /^Next: Matrix multiplication$/ }))
      expect(screen.queryByText('Quick check · Softmax')).not.toBeInTheDocument()
      expect(await screen.findByText('Matrix multiplication')).toBeInTheDocument()
      expect(learnEnsureCardsForConcept).not.toHaveBeenCalled()
      expect(studyMarkDone).not.toHaveBeenCalled()

      await user.click(await screen.findByRole('button', { name: 'Quiz me' }))
      expect(await screen.findByText('Quick check · Matrix multiplication')).toBeInTheDocument()
    })

    it('"Not now" closes the quiz and changes nothing', async () => {
      const user = userEvent.setup()
      const learnEnsureCardsForConcept = vi.fn().mockResolvedValue([])
      const studyMarkDone = vi.fn().mockResolvedValue(null)
      render(
        <TestProviders
         
          studyMarkKnown={vi.fn()}
          learnEnsureCardsForConcept={learnEnsureCardsForConcept}
          studyMarkDone={studyMarkDone}
        >
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      await openSoftmax(user)
      await user.click(await screen.findByRole('button', { name: 'Quiz me' }))
      await user.click(await screen.findByRole('button', { name: 'Not now' }))
      expect(screen.queryByText('Quick check · Softmax')).not.toBeInTheDocument()
      expect(learnEnsureCardsForConcept).not.toHaveBeenCalled()
      expect(studyMarkDone).not.toHaveBeenCalled()
    })

    it('"Mark concept done" creates cards, grades the answers, and marks it done', async () => {
      const user = userEvent.setup()
      // Softmax's quick check (understanding first): the shape card (#2), then the formula card (#1).
      const cards = [{ id: 'card_1', learnRef: 'softmax#card:c1' }, { id: 'card_2', learnRef: 'softmax#card:c2' }]
      const learnEnsureCardsForConcept = vi.fn().mockResolvedValue(cards)
      const studyMarkDone = vi.fn().mockResolvedValue(null)
      const cardApplyReview = vi.fn().mockResolvedValue(null)
      render(
        <TestProviders
         
          studyMarkKnown={vi.fn()}
          learnEnsureCardsForConcept={learnEnsureCardsForConcept}
          studyMarkDone={studyMarkDone}
          cardApplyReview={cardApplyReview}
        >
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      await openSoftmax(user)
      await user.click(await screen.findByRole('button', { name: 'Quiz me' }))
      await user.type(await screen.findByLabelText('Your answer'), '(B, T, V)')
      await user.click(await screen.findByRole('button', { name: 'Check' }))
      await user.click(await screen.findByRole('button', { name: 'Show answer' }))
      await user.click(await screen.findByRole('button', { name: 'Easy' }))
      await user.click(await screen.findByRole('button', { name: 'Mark concept done' }))
      expect(learnEnsureCardsForConcept).toHaveBeenCalled()
      expect(cardApplyReview).toHaveBeenCalledWith(at(cards, 1).id, 'good')
      expect(cardApplyReview).toHaveBeenCalledWith(at(cards, 0).id, 'easy')
      expect(studyMarkDone).toHaveBeenCalledWith('softmax')
      // Finishing the quiz stays put; the learner moves on with the pager when ready.
      expect(screen.getByText('Softmax')).toBeInTheDocument()
    })
  })

  describe('Continue: your place is the next thing to learn, from the study records in the vault', () => {
    function renderForContinue() {
      render(
        <TestProviders studyMarkKnown={vi.fn()}>
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      return userEvent.setup()
    }
    afterEach(() => {
      readModelRowsByKind = {}
      vi.unstubAllGlobals()
    })

    it('goes to the first unfinished page with empty storage: a second device, or cleared app storage', async () => {
      vi.stubGlobal('localStorage', new MemoryStorage())
      readModelRowsByKind = { study: [{ slug: 'softmax', state: 'done' }, { slug: 'matmul', state: 'done' }] }
      const user = renderForContinue()
      await user.click(await screen.findByRole('button', { name: 'Continue' }))
      expect(await screen.findByRole('heading', { name: 'Scaled dot-product attention', level: 2 })).toBeInTheDocument()
    })

    it('a page browsed on this device does not move it, and the old device key is not read', async () => {
      const storage = new MemoryStorage()
      storage.setItem('poutine.learn.lastConcept.v1', 'attention')
      vi.stubGlobal('localStorage', storage)
      const user = renderForContinue()
      await user.click(await screen.findByRole('button', { name: 'Continue' }))
      expect(await screen.findByRole('heading', { name: 'Softmax', level: 2 })).toBeInTheDocument()
    })

    it('reopens the page at the tab you left on this device (PLAN §16.3 item 10)', async () => {
      const storage = new MemoryStorage()
      storage.setItem('poutine.learn.places.v1', JSON.stringify({ attention: { tab: 'see', scrollTop: 0 } }))
      vi.stubGlobal('localStorage', storage)
      readModelRowsByKind = { study: [{ slug: 'softmax', state: 'done' }, { slug: 'matmul', state: 'done' }] }
      const user = renderForContinue()
      await user.click(await screen.findByRole('button', { name: 'Continue' }))
      expect(await screen.findByRole('heading', { name: 'Scaled dot-product attention', level: 2 })).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: 'See' })).toHaveAttribute('aria-selected', 'true')
    })
  })

  it('starts Python loading as soon as Learn opens, not on the first Run (PLAN §14.3 S8)', () => {
    const warmUp = vi.spyOn(KernelClient.prototype, 'warmUp').mockImplementation(() => {})
    try {
      render(
        <TestProviders studyMarkKnown={vi.fn()}>
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      expect(warmUp).toHaveBeenCalled()
    } finally {
      warmUp.mockRestore()
    }
  })

  describe('v9 memory', () => {
    it('colours done concepts by recall (M7)', async () => {
      readModelRowsByKind = {
        study: [{ slug: 'matmul', state: 'done' }],
        card: [
          { id: 'c1', front: 'f', back: 'b', intervalDays: 7, repetitions: 2, lastReviewedAt: '2026-01-01T00:00:00.000Z', sourceId: 'study_matmul' },
          { id: 'c2', front: 'f2', back: 'b2', intervalDays: 0, repetitions: 0, sourceId: 'study_matmul' },
        ],
      }
      render(
        <TestProviders studyMarkKnown={vi.fn()}>
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      // (7/21 + 0) / 2 ≈ 17%.
      expect(await screen.findByLabelText('Done · recall 17%')).toBeInTheDocument()
    })

    it('"I already know this" creates the concept cards together with its glossary cards (M5)', async () => {
      const user = userEvent.setup()
      const learnEnsureCardsForConcept = vi.fn().mockResolvedValue([])
      const studyMarkKnown = vi.fn().mockResolvedValue(null)
      render(
        <TestProviders
         
          studyMarkKnown={studyMarkKnown}
          learnEnsureCardsForConcept={learnEnsureCardsForConcept}
        >
          <LearnPanel onOpenReview={vi.fn()} />
        </TestProviders>,
      )
      await user.click(await screen.findByText('Softmax'))
      await user.click(await screen.findByRole('button', { name: 'I already know this' }))
      expect(studyMarkKnown).toHaveBeenCalledWith('softmax')
      expect(learnEnsureCardsForConcept).toHaveBeenCalledWith(expect.objectContaining({ id: 'softmax' }), { glossary: testPack.glossary, contrasts: testPack.contrasts ?? [] })
    })
  })

  it('shows a progress indicator, not an empty state, while the Learn pack loads', () => {
    currentPack = null
    render(<TestProviders studyMarkKnown={vi.fn()}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
    const loading = screen.getByRole('status', { name: 'Loading the Learn pack…' })
    expect(loading).toHaveClass('progress-indicator')
    expect(loading).not.toHaveClass('dock-empty')
  })

  it('shows a failed Learn pack as an alert with Retry, not an empty state', async () => {
    currentPackError = 'disk full'
    const user = userEvent.setup()
    render(<TestProviders studyMarkKnown={vi.fn()}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load the Learn pack: disk full")
    expect(alert).not.toHaveClass('dock-empty')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retryLearnPack).toHaveBeenCalledTimes(1)
  })

  describe('packs (docs/learn/pack-contract.md §6)', () => {
    it('tells you to open a vault before a pack can be installed', () => {
      readModelRowsByKind = { learnpack: [] }
      render(<TestProviders studyMarkKnown={vi.fn()} workspaceReady={false}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
      expect(screen.getByText('Open a vault to install packs.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled()
    })

    it('shows the library, not the course, until the pack is installed, and installs it', async () => {
      readModelRowsByKind = { learnpack: [] }
      learnpackInstall.mockClear()
      render(<TestProviders studyMarkKnown={vi.fn()}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
      expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Install' }))
      expect(learnpackInstall).toHaveBeenCalledWith('ai', expect.stringMatching(/^[0-9a-f]{12}$/))
    })

    it('opens the library from an installed pack and uninstalls without touching progress', async () => {
      deleteObjectWithoutConfirm.mockClear()
      render(<TestProviders studyMarkKnown={vi.fn()}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
      await userEvent.click(screen.getByRole('tab', { name: 'Library' }))
      expect(screen.getByText('installed')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
      expect(deleteObjectWithoutConfirm).toHaveBeenCalledTimes(1)
      expect(deleteObjectWithoutConfirm).toHaveBeenCalledWith('learnpack', 'learnpack_ai')
    })

    it('Learn uninstall stays on the library when blocked', async () => {
      deleteObjectWithoutConfirm.mockReset()
      deleteObjectWithoutConfirm.mockResolvedValueOnce('blocked')
      render(<TestProviders studyMarkKnown={vi.fn()}><LearnPanel onOpenReview={vi.fn()} /></TestProviders>)
      await userEvent.click(screen.getByRole('tab', { name: 'Library' }))
      await userEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
      expect(deleteObjectWithoutConfirm).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('button', { name: 'Uninstall' })).toBeInTheDocument()

      deleteObjectWithoutConfirm.mockResolvedValueOnce('deleted')
      await userEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Uninstall' })).toBeNull())
    })
  })
})
