import { recordWithDefaults } from '../domain/newRecord'
import { objectActionSpies } from '../test/objectActions.testkit'
import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetReviewSessionStore } from '../app/reviewSessionStore'
import { registerCardReviewActions } from '../app/cardReviewActions'
import { localDateKey } from '../domain/dateKeys'
import { reviewGradeIntervalDays } from '../domain/cardScheduling'
import { reviewGradeButtonLabel } from '../domain/spacedRepetition'
import { MemoryStorage } from '../learn/domain/__fixtures__/memoryStorage'
import { FlashcardReviewPanel } from './FlashcardReviewPanel'
import * as learnFeedback from '../learn/feedback/learnFeedback'
import { VaultSettingsInnerProvider } from '../app/contexts/VaultSettingsContextHooks'
import { RecordActionsInnerProvider } from '../app/contexts/RecordActionsContextHooks'
import { NavigationInnerProvider } from '../app/contexts/NavigationContextHooks'
import type { VaultSettingsApi } from '../app/contexts/VaultSettingsContextTypes'
import type { RecordActionsApi } from '../app/contexts/RecordActionsContextTypes'
import type { NavigationApi } from '../app/contexts/NavigationContextTypes'
import { LearnCodeGraderProvider, type LearnCodeGrader } from '../learn/context/LearnCodeGraderContext.ts'
import { testPack } from '../learn/components/__fixtures__/testPack.ts'
import type { CardListRow } from '../services/readModel'
import type { CardRecord } from '../domain/types'
import type { ReviewSourceFilter } from '../app/flashcardReviewModel'
import type { LearnPack } from '../learn/domain/packTypes.ts'

// testPack plus v9 card types on softmax (indices 4-6) and prerequisites on attention (leech test).
const softmaxFixture = testPack.concepts.find((concept) => concept.id === 'softmax')!
const v9Pack: LearnPack = {
  ...testPack,
  concepts: testPack.concepts.map((concept) => {
    if (concept.id === 'attention') return { ...concept, needs: ['matmul', 'softmax'] }
    if (concept.id !== 'softmax') return concept
    return {
      ...softmaxFixture,
      cards: [
        ...softmaxFixture.cards,
        { id: 'c4', type: 'order', front: 'In what order does softmax run?', back: 'max, exp, divide', items: ['subtract the max', 'exponentiate', 'divide by the sum'] },
        { id: 'c5', type: 'bug', front: 'Why does this softmax overflow? Fix it.', back: 'It never subtracts the max.', exercise: 'fix-softmax' },
        {
          id: 'c6',
          type: 'picture',
          front: 'Which label gets the most probability?',
          back: 'cat',
          viz: { primitive: 'distribution', params: { labels: ['cat', 'dog'], logits: [2, 1] } },
        },
      ],
      exercises: [
        ...softmaxFixture.exercises,
        { id: 'fix-softmax', prompt: 'Fix it.', starter: 'def softmax(z):\n    return z.exp() / z.exp().sum()\n', solution: 'pass', test: 'assert True' },
      ],
    }
  }),
}

vi.mock('../learn/pack/learnPackStore.ts', () => ({
  useLearnPack: () => ({ pack: v9Pack, error: '' }),
}))

let dueRowsBySourceFilter: Partial<Record<ReviewSourceFilter, CardListRow[]>> = {}
const queryDueCardRowsMock = vi.fn((_readModel: unknown, _todayKey: unknown, _limit: unknown, sourceFilter: ReviewSourceFilter = 'all') => {
  const rows = dueRowsBySourceFilter[sourceFilter] ?? []
  return { rows, totalCount: rows.length, error: '' }
})
let practiceRows: CardListRow[] = []
vi.mock('../app/flashcardReviewModel', async () => {
  const actual = await vi.importActual<typeof import('../app/flashcardReviewModel')>('../app/flashcardReviewModel')
  return {
    ...actual,
    queryDueCardRows: (...args: Parameters<typeof queryDueCardRowsMock>) => queryDueCardRowsMock(...args),
    queryPracticeCardRows: () => ({ rows: practiceRows, error: '' }),
    queryDueCardCount: () => ({ availability: 'ready', count: (dueRowsBySourceFilter.all ?? []).length }),
    queryCardsDueOn: () => ({ totalCount: 0, error: '' }),
  }
})

let cardRecordsById = new Map<string, CardRecord>()
let sourceRows: Array<{ id: string; title?: string }> = []
vi.mock('../app/readModelListRows', () => ({
  objectRecordForIdFromReadModel: (_index: unknown, { id }: { id: string }) => cardRecordsById.get(id) ?? null,
  queryReadModelListRows: (_index: unknown, query: { filters?: { id?: string } }) => {
    const rows = sourceRows.filter((row) => row.id === query.filters?.id)
    return { rows, totalCount: rows.length, error: '' }
  },
}))

function cardRow(overrides: Partial<CardListRow> & { id: string }): CardListRow {
  return {
    kind: 'card',
    title: overrides.front ?? overrides.id,
    front: '',
    back: '',
    sourceId: undefined,
    intervalDays: 0,
    repetitions: 0,
    dueDate: '2026-01-01',
    lastReviewedAt: '',
    suspended: false,
    cardType: undefined,
    learnRef: undefined,
    lapses: 0,
    fsrsStability: 0,
    fsrsDifficulty: 0,
    fsrsState: undefined,
    fsrsLastReview: undefined,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    path: `card/${overrides.id}.toml`,
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function cardRecordFor(row: CardListRow): CardRecord {
  return recordWithDefaults('card', {
    id: row.id,
    front: row.front,
    back: row.back,
    sourceId: row.sourceId,
    intervalDays: row.intervalDays,
    repetitions: row.repetitions,
    dueDate: row.dueDate,
    lastReviewedAt: row.lastReviewedAt || undefined,
    suspended: row.suspended,
    cardType: row.cardType,
    learnRef: row.learnRef,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    archived: row.archived,
  })
}

function setDueRows(rows: CardListRow[], sourceFilter: ReviewSourceFilter = 'all') {
  dueRowsBySourceFilter = { [sourceFilter]: rows }
  cardRecordsById = new Map(rows.map((row) => [row.id, cardRecordFor(row)]))
  practiceRows = []
}

function renderPanel(options: { cardApplyReview?: ReturnType<typeof vi.fn>; grader?: LearnCodeGrader} = {}) {
  const cardApplyReview = options.cardApplyReview ?? vi.fn().mockResolvedValue(null)
  const { navActions, open: openObjectReference } = objectActionSpies()
  const tree: ReactNode = (
    <VaultSettingsInnerProvider value={{ workspaceReady: true } as unknown as VaultSettingsApi}>
      <RecordActionsInnerProvider value={{ cardApplyReview } as unknown as RecordActionsApi}>
        <NavigationInnerProvider value={{ navActions } as unknown as NavigationApi}>
          <FlashcardReviewPanel />
        </NavigationInnerProvider>
      </RecordActionsInnerProvider>
    </VaultSettingsInnerProvider>
  )
  const withGrader = options.grader ? <LearnCodeGraderProvider value={options.grader}>{tree}</LearnCodeGraderProvider> : tree
  render(withGrader)
  return { cardApplyReview, openObjectReference }
}

const factRow = cardRow({ id: 'card_fact', front: 'Who introduced *softmax*?', back: 'A 1990 paper on neural-network outputs.', sourceId: 'study_softmax', cardType: 'fact', learnRef: 'softmax#card:c0' })
const shapeRow = cardRow({ id: 'card_shape', front: 'Shape?', back: '(B, T, V)', sourceId: 'study_softmax', cardType: 'shape', learnRef: 'softmax#card:c2' })
const codeRow = cardRow({ id: 'card_code', front: "Complete `softmax`.", back: 'Subtract the max.', sourceId: 'study_softmax', cardType: 'code', learnRef: 'softmax#card:c3' })
const otherRow = cardRow({ id: 'card_other', front: 'Plain front', back: 'Plain back', sourceId: 'note_1' })

describe('FlashcardReviewPanel', () => {
  beforeEach(() => {
    resetReviewSessionStore()
  })
  it('segmented control filters the due count by source and defaults to "all"', async () => {
    dueRowsBySourceFilter = { all: [factRow, otherRow], learn: [factRow], other: [otherRow] }
    renderPanel()
    expect(await screen.findByText('2 cards due for review.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All' })).toHaveClass('button-selected')

    await userEvent.setup().click(screen.getByRole('button', { name: 'Learn' }))
    // K8: the deck filter narrows only the queue, and says so against the one due count.
    expect(await screen.findByText('1 card due for review (2 due · 1 in this deck).')).toBeInTheDocument()
  })

  it('a non-Learn card keeps the plain reveal + self-grade flow', async () => {
    setDueRows([otherRow])
    const { cardApplyReview } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    expect(screen.getByText('Plain front')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    // A11-6: focus moves to the answer, which a screen reader reads, never to the page.
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Answer' }))
    await user.click(screen.getByRole('button', { name: /Good/ }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(otherRow.id, 'good', expect.any(String), undefined))
  })

  it('summarizes grades and practices missed cards without rescheduling', async () => {
    setDueRows([otherRow])
    const cardApplyReview = vi.fn().mockResolvedValue(cardRecordFor(otherRow))
    renderPanel({ cardApplyReview })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    await user.click(screen.getByRole('button', { name: /Again/ }))
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    await user.click(screen.getByRole('button', { name: /Good/ }))
    expect(await screen.findByText(/Session complete — 2 reviewed, 50% recalled/)).toBeInTheDocument()
    expect(screen.getByText('Again 1, Hard 0, Good 1, Easy 0')).toBeInTheDocument()
    expect(screen.getByText('Next due: 0 tomorrow')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Review the 1 missed again' }))
    expect(screen.getByText('Plain front')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    await user.click(screen.getByRole('button', { name: /Good/ }))
    expect(cardApplyReview).toHaveBeenCalledTimes(2)
  })

  it('links the note a card was made from and opens it in a new group', async () => {
    sourceRows = [{ id: 'note_abc', title: 'Softmax note' }]
    setDueRows([cardRow({ id: 'card_note', front: 'Q', back: 'A', sourceId: 'note_abc' })])
    const { openObjectReference } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'from Softmax note' }))
    expect(openObjectReference).toHaveBeenCalledWith({ kind: 'note', id: 'note_abc', mode: 'new-group' })
    // The source is an object link: Cmd-click opens it in the same group (item 83).
    fireEvent.click(screen.getByRole('button', { name: 'from Softmax note' }), { metaKey: true })
    expect(openObjectReference).toHaveBeenLastCalledWith({ kind: 'note', id: 'note_abc', mode: 'same-group-background' })
    sourceRows = []
  })

  it('shows the interval the review would write on each grade button', async () => {
    setDueRows([otherRow])
    const record = cardRecordFor(otherRow)
    const unregister = registerCardReviewActions({
      undoGrade: async () => null,
      suspend: async () => null,
      buryUntilTomorrow: async () => null,
      openDraft: () => undefined,
      readCard: async () => record,
    })
    renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    const days = reviewGradeIntervalDays(record, 'good', localDateKey(new Date()))
    expect(await screen.findByRole('button', { name: reviewGradeButtonLabel('good', days, 3) })).toBeInTheDocument()
    unregister()
  })

  it.each([
    ['is praised once the grade is saved', { id: 'saved' }, 1],
    ['is not praised when the grade fails to save', null, 0],
  ])('a self-graded card %s', async (_name, saved, praised) => {
    setDueRows([otherRow])
    const feedback = vi.spyOn(learnFeedback, 'feedbackForAnswer')
    const { cardApplyReview } = renderPanel({ cardApplyReview: vi.fn().mockResolvedValue(saved) })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    await user.click(screen.getByRole('button', { name: /Good/ }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalled())
    await waitFor(() => expect(feedback).toHaveBeenCalledTimes(praised))
    feedback.mockRestore()
  })

  it('shape card: auto-grades from the typed answer but lets the reviewer override', async () => {
    setDueRows([shapeRow])
    const { cardApplyReview } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))

    await user.type(screen.getByLabelText('Your answer'), '(B, T)')
    await user.click(screen.getByRole('button', { name: 'Check' }))

    const againButton = await screen.findByRole('button', { name: /Again/ })
    expect(againButton).toHaveClass('flashcard-grade-suggested')

    // Override the auto-suggested "again" with "good".
    await user.click(screen.getByRole('button', { name: /Good/ }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(shapeRow.id, 'good', expect.any(String), '(B, T)'))
  })

  it('code card: passing on the first try grades "good"', async () => {
    setDueRows([codeRow])
    const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: true })
    const { cardApplyReview } = renderPanel({ grader })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(codeRow.id, 'good', expect.any(String), undefined))
    expect(grader).toHaveBeenCalledWith('softmax', 'stable-softmax', expect.any(String))
  })

  it('code card: passing after revealing the hint grades "hard"', async () => {
    setDueRows([codeRow])
    const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: true })
    const { cardApplyReview } = renderPanel({ grader })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Show hint' }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(codeRow.id, 'hard', expect.any(String), undefined))
  })

  it('code card: a failing check grades "again"', async () => {
    setDueRows([codeRow])
    const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: false, message: 'AssertionError' })
    const { cardApplyReview } = renderPanel({ grader })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(codeRow.id, 'again', expect.any(String), undefined))
    expect(await screen.findByText('AssertionError')).toBeInTheDocument()
  })

  it('tapping the Learn card\'s concept name opens the concept in Learn', async () => {
    setDueRows([factRow])
    const { openObjectReference } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.click(screen.getByRole('button', { name: 'Softmax' }))
    expect(openObjectReference).toHaveBeenCalledWith({ kind: 'study', id: 'study_softmax' })
  })

  it('exposes the card text to screen readers instead of hiding it behind the button label (F6)', async () => {
    setDueRows([otherRow])
    renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    // The front text must be readable content, not swallowed by an
    // aria-label on an ancestor button (which replaces the accessible name
    // and hides everything inside it from screen readers).
    const front = screen.getByText('Plain front')
    expect(front.closest('button')).toBeNull()
    const showAnswer = screen.getByRole('button', { name: 'Show answer' })
    expect(showAnswer).toHaveAccessibleName('Show answer')
    await user.click(showAnswer)
    const back = screen.getByText('Plain back')
    expect(back.closest('button')).toBeNull()
  })

  describe('keyboard grading scope (F1)', () => {
    it('ignores a digit key held with a modifier (e.g. Cmd+1 for tab switching)', async () => {
      setDueRows([otherRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      fireEvent.keyDown(window, { key: '1', metaKey: true })
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      expect(cardApplyReview).not.toHaveBeenCalled()
    })

    it('ignores a repeated (held-down) digit key', async () => {
      setDueRows([otherRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      fireEvent.keyDown(window, { key: '1', repeat: true })
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      expect(cardApplyReview).not.toHaveBeenCalled()
    })

    it('ignores digit keys while focus is inside another panel', async () => {
      setDueRows([otherRow])
      const outside = document.createElement('button')
      outside.textContent = 'Other panel control'
      document.body.appendChild(outside)
      try {
        const { cardApplyReview } = renderPanel()
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Start review' }))
        await user.click(screen.getByRole('button', { name: 'Show answer' }))
        outside.focus()
        expect(document.activeElement).toBe(outside)
        fireEvent.keyDown(outside, { key: '1' })
        await new Promise((resolve) => window.setTimeout(resolve, 0))
        expect(cardApplyReview).not.toHaveBeenCalled()
      } finally {
        outside.remove()
      }
    })

    it('still grades via a plain digit key once the panel is (or nothing else is) focused', async () => {
      setDueRows([otherRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      fireEvent.keyDown(window, { key: '3' })
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(otherRow.id, 'good', expect.any(String), undefined))
    })
  })

  describe('v9 card types (design §11.1)', () => {
    const orderRow = cardRow({ id: 'card_order', front: 'In what order does softmax run?', back: 'max, exp, divide', sourceId: 'study_softmax', cardType: 'order', learnRef: 'softmax#card:c4' })
    const bugRow = cardRow({ id: 'card_bug', front: 'Why does this softmax overflow? Fix it.', back: 'It never subtracts the max.', sourceId: 'study_softmax', cardType: 'bug', learnRef: 'softmax#card:c5' })
    const pictureRow = cardRow({ id: 'card_picture', front: 'Which label gets the most probability?', back: 'cat', sourceId: 'study_softmax', cardType: 'picture', learnRef: 'softmax#card:c6' })
    const whyRow = cardRow({ id: 'card_why', front: 'Why subtract the max?', back: 'So exp never overflows.', sourceId: 'study_softmax', cardType: 'why', learnRef: 'softmax#card:c9' })
    const termRow = cardRow({ id: 'card_term', front: 'What does “logits” mean?', back: 'Raw scores.', sourceId: 'study_softmax', cardType: 'term', learnRef: 'softmax#term:logits:forward' })

    it('order: an exact order suggests Good; a wrong one suggests Again, and the reviewer can override', async () => {
      setDueRows([orderRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      for (const item of ['exponentiate', 'subtract the max', 'divide by the sum']) {
        await user.click(screen.getByRole('button', { name: `Place “${item}”` }))
      }
      await user.click(screen.getByRole('button', { name: 'Check' }))
      expect(screen.getByText('Not quite. The order is:')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Again/ })).toHaveClass('flashcard-grade-suggested')
      await user.click(screen.getByRole('button', { name: /Hard/ }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(orderRow.id, 'hard', expect.any(String), 'exponentiate → subtract the max → divide by the sum'))
    })

    it('order: the exact order suggests Good', async () => {
      setDueRows([orderRow])
      renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      for (const item of ['subtract the max', 'exponentiate', 'divide by the sum']) {
        await user.click(screen.getByRole('button', { name: `Place “${item}”` }))
      }
      await user.click(screen.getByRole('button', { name: 'Check' }))
      expect(screen.getByRole('button', { name: /Good/ })).toHaveClass('flashcard-grade-suggested')
    })

    it('bug: the exercise starter loads in the editor and Check grades through LearnCodeGrader', async () => {
      setDueRows([bugRow])
      const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: true })
      const { cardApplyReview } = renderPanel({ grader })
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(await screen.findByRole('button', { name: 'Check' }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(bugRow.id, 'good', expect.any(String), undefined))
      expect(grader).toHaveBeenCalledWith('softmax', 'fix-softmax', expect.stringContaining('z.exp() / z.exp().sum()'))
    })

    it('bug: passing after the hint is Hard; failing is Again', async () => {
      setDueRows([bugRow])
      const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: true })
      const { cardApplyReview } = renderPanel({ grader })
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(screen.getByRole('button', { name: 'Show hint' }))
      await user.click(screen.getByRole('button', { name: 'Check' }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(bugRow.id, 'hard', expect.any(String), undefined))
    })

    it('bug: a failing check grades Again', async () => {
      setDueRows([bugRow])
      const grader: LearnCodeGrader = vi.fn().mockResolvedValue({ passed: false, message: 'OverflowError' })
      const { cardApplyReview } = renderPanel({ grader })
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      await user.click(screen.getByRole('button', { name: 'Check' }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(bugRow.id, 'again', expect.any(String), undefined))
    })

    it('picture: renders the visual above the question, then self-grades', async () => {
      setDueRows([pictureRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      const face = document.querySelector('.flashcard-review-picture') as HTMLElement
      const viz = face.querySelector('.learn-viz-root')
      const question = screen.getByText('Which label gets the most probability?')
      expect(viz).not.toBeNull()
      expect(viz!.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      expect(screen.getByText('cat', { selector: '.flashcard-review-picture-back p' })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /Easy/ }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(pictureRow.id, 'easy', expect.any(String), undefined))
    })

    it('why and term cards are self-graded text', async () => {
      setDueRows([whyRow, termRow])
      const { cardApplyReview } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      expect(screen.getByText('Why subtract the max?')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      await user.click(screen.getByRole('button', { name: /Good/ }))
      await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(whyRow.id, 'good', expect.any(String), undefined))
    })
  })

  describe('leeches (M4)', () => {
    it('a card missed 8+ times (K7) offers "Relearn <concept>" and links its prerequisites', async () => {
      const leechRow = cardRow({ id: 'card_leech', front: 'What does attention compute?', back: 'A weighted average.', sourceId: 'study_attention', cardType: 'name', learnRef: 'attention#card:c0', lapses: 8 })
      setDueRows([leechRow])
      const { openObjectReference } = renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      expect(screen.getByText(/Missed 8 times/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Relearn Scaled dot-product attention' }))
      expect(openObjectReference).toHaveBeenCalledWith({ kind: 'study', id: 'study_attention', mode: 'new-group' })
      const prerequisites = screen.getByRole('group', { name: 'Prerequisites' })
      expect(prerequisites).toHaveTextContent('Softmax')
      expect(prerequisites).toHaveTextContent('Matrix multiplication')
      await user.click(screen.getByRole('button', { name: 'Matrix multiplication' }))
      expect(openObjectReference).toHaveBeenCalledWith({ kind: 'study', id: 'study_matmul', mode: 'new-group' })
    })

    it('shows nothing extra for a card with fewer lapses', async () => {
      setDueRows([cardRow({ ...factRow, lapses: 7 })])
      renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      expect(screen.queryByRole('note', { name: 'Struggling card' })).not.toBeInTheDocument()
    })
  })

  describe('interleaving and mixed practice (PLAN §16.1 item 6)', () => {
    const fact2 = cardRow({ id: 'card_fact2', front: 'Why "soft" max?', back: 'Everyone gets a share.', sourceId: 'study_softmax', cardType: 'fact', learnRef: 'softmax#card:c1' })

    it('never shows two cards from one page in a row when another page is due', async () => {
      setDueRows([factRow, fact2, otherRow])
      // A saved record lets the session advance to the next card.
      renderPanel({ cardApplyReview: vi.fn().mockResolvedValue({ id: 'saved' }) })
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Start review' }))
      expect(screen.getByText(/Who introduced/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Show answer' }))
      await user.click(screen.getByRole('button', { name: /Good/ }))
      expect(await screen.findByText('Plain front')).toBeInTheDocument()
    })

    it('offers Mixed practice once there are Learn cards, and starts a session with them', async () => {
      setDueRows([])
      practiceRows = [factRow, fact2]
      cardRecordsById = new Map(practiceRows.map((row) => [row.id, cardRecordFor(row)]))
      renderPanel()
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Mixed practice' }))
      expect(screen.getByRole('button', { name: 'Show answer' })).toBeInTheDocument()
    })

    it('hides Mixed practice with fewer than two Learn cards', async () => {
      setDueRows([otherRow])
      renderPanel()
      expect(await screen.findByRole('button', { name: 'Start review' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Mixed practice' })).toBeNull()
    })
  })

  it('a wrong shape answer goes on the card with its grade, one write, and nothing before the grade (PLAN §16.1 item 4)', async () => {
    setDueRows([shapeRow])
    const { cardApplyReview } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.type(screen.getByLabelText('Your answer'), '(B, T)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(cardApplyReview).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /Again/ }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(shapeRow.id, 'again', expect.any(String), '(B, T)'))
    expect(cardApplyReview).toHaveBeenCalledTimes(1)
  })

  it('a right shape answer tells the review to empty the stored wrong answer', async () => {
    setDueRows([shapeRow])
    const { cardApplyReview } = renderPanel()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.type(screen.getByLabelText('Your answer'), '(B, T, V)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await user.click(screen.getByRole('button', { name: /Good/ }))
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith(shapeRow.id, 'good', expect.any(String), null))
  })

  it('the wrong answer on the card shows on a device with empty storage, and the old device key is not read', async () => {
    const storage = new MemoryStorage()
    storage.setItem('poutine.learn.lastWrongAnswers.v1', JSON.stringify({ [shapeRow.id]: '(from device storage)' }))
    vi.stubGlobal('localStorage', storage)
    setDueRows([{ ...shapeRow, lastWrongAnswer: '(B, T)', lastWrongAt: '2026-10-03T09:00:00.000Z' }])
    const user = userEvent.setup()
    renderPanel()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.type(screen.getByLabelText('Your answer'), '(B, T, V)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByText('Last time you answered: (B, T)')).toBeInTheDocument()
    expect(storage.getItem('poutine.learn.lastWrongAnswers.v1')).toContain('from device storage')
    vi.unstubAllGlobals()
  })

  it('a card with no stored wrong answer shows none, whatever the old device key holds', async () => {
    const storage = new MemoryStorage()
    storage.setItem('poutine.learn.lastWrongAnswers.v1', JSON.stringify({ [shapeRow.id]: '(from device storage)' }))
    vi.stubGlobal('localStorage', storage)
    setDueRows([shapeRow])
    const user = userEvent.setup()
    renderPanel()
    await user.click(await screen.findByRole('button', { name: 'Start review' }))
    await user.type(screen.getByLabelText('Your answer'), '(B, T)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByRole('button', { name: /Again/ })).toHaveClass('flashcard-grade-suggested')
    expect(screen.queryByText(/Last time you answered/)).toBeNull()
    vi.unstubAllGlobals()
  })

})
