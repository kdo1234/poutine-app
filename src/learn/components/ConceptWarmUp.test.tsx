import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConceptWarmUp } from './ConceptWarmUp'
import { testPack } from './__fixtures__/testPack.ts'
import { RecordActionsInnerProvider } from '../../app/contexts/RecordActionsContextHooks'
import type { RecordActionsApi } from '../../app/contexts/RecordActionsContextTypes'
import type { CardListRow } from '../../services/readModel'
import type { LearnPack } from '../domain/packTypes.ts'
import { at } from '../../test/at';

vi.mock('../../app/readModelListRows', () => ({
  objectRecordForIdFromReadModel: (_index: unknown, { id }: { id: string }) => ({ id, kind: 'card-record' }),
}))

// attention builds on matmul, which builds on softmax.
const pack: LearnPack = {
  ...testPack,
  concepts: testPack.concepts.map((concept) => (
    concept.id === 'attention' ? { ...concept, needs: ['matmul'] } : concept.id === 'matmul' ? { ...concept, needs: ['softmax'] } : concept
  )),
}
const attention = pack.concepts.find((concept) => concept.id === 'attention')!

function row(id: string, sourceId: string, patch: Partial<CardListRow> = {}): CardListRow {
  return {
    kind: 'card', id, title: id, front: `${id} front?`, back: `${id} back`, sourceId, intervalDays: 5, repetitions: 2,
    dueDate: '2099-01-01', lastReviewedAt: '', suspended: false, cardType: 'name', learnRef: undefined, lapses: 0,
    fsrsStability: 0, fsrsDifficulty: 0, fsrsState: undefined, fsrsLastReview: undefined, createdAt: '', updatedAt: '', path: '',
    pinned: false, archived: false, fields: {}, ...patch,
  }
}

function renderWarmUp(cardsBySlug: Map<string, CardListRow[]>, cardApplyReview = vi.fn().mockResolvedValue(null)) {
  const wrap = (node: ReactNode) => (
    <RecordActionsInnerProvider value={{ cardApplyReview } as unknown as RecordActionsApi}>{node}</RecordActionsInnerProvider>
  )
  const view = render(wrap(<ConceptWarmUp pack={pack} concept={attention} cardsBySlug={cardsBySlug} />))
  return { ...view, cardApplyReview, rerenderWith: (next: Map<string, CardListRow[]>) => view.rerender(wrap(<ConceptWarmUp pack={pack} concept={attention} cardsBySlug={next} />)) }
}

describe('ConceptWarmUp (M3)', () => {
  it('is hidden when no prerequisite has cards', () => {
    const { container } = renderWarmUp(new Map([['attention', [row('own', 'study_attention', { dueDate: '2000-01-01' })]]]))
    expect(container).toBeEmptyDOMElement()
  })

  it('shows up to two prerequisite cards, due first, and grades through the card scheduler', async () => {
    const user = userEvent.setup()
    const cards = new Map([
      ['softmax', [row('s_due', 'study_softmax', { dueDate: '2000-01-01' }), row('s_strong', 'study_softmax', { intervalDays: 90 })]],
      ['matmul', [row('m_weak', 'study_matmul', { intervalDays: 1 })]],
    ])
    const { cardApplyReview, rerenderWith } = renderWarmUp(cards)
    expect(screen.getByText('s_due front?')).toBeInTheDocument()
    expect(screen.getByText('m_weak front?')).toBeInTheDocument()
    expect(screen.queryByText('s_strong front?')).not.toBeInTheDocument()

    await user.click(at(screen.getAllByRole('button', { name: 'Show answer' }), 0))
    await user.click(screen.getByRole('button', { name: 'Good' }))
    // Graded by id: the review reads the card from its file (a row leaves out its reviewLog).
    await waitFor(() => expect(cardApplyReview).toHaveBeenCalledWith('s_due', 'good'))
    await waitFor(() => expect(screen.queryByText('s_due front?')).not.toBeInTheDocument())

    // The read model refreshes after grading; the frozen pick doesn't pull a new card in.
    rerenderWith(new Map([
      ['softmax', [row('s_due', 'study_softmax', { dueDate: '2099-02-01' }), row('s_strong', 'study_softmax', { intervalDays: 90 })]],
      ['matmul', [row('m_weak', 'study_matmul', { intervalDays: 1 })]],
    ]))
    expect(screen.queryByText('s_strong front?')).not.toBeInTheDocument()
    expect(screen.getByText('m_weak front?')).toBeInTheDocument()
  })

  it('disappears when dismissed', async () => {
    const user = userEvent.setup()
    renderWarmUp(new Map([['softmax', [row('s1', 'study_softmax')]]]))
    await user.click(screen.getByRole('button', { name: 'Dismiss warm-up' }))
    expect(screen.queryByRole('region', { name: 'Warm up' })).not.toBeInTheDocument()
  })
})
