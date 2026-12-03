import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { useQuickCheckFlow } from './useQuickCheckFlow'
import { testPack } from '../components/__fixtures__/testPack.ts'
import { RecordActionsInnerProvider } from '../../app/contexts/RecordActionsContextHooks'
import type { RecordActionsApi } from '../../app/contexts/RecordActionsContextTypes'
import { at } from '../../test/at';

vi.mock('../pack/learnPackStore.ts', () => ({
  useLearnPack: () => ({ pack: testPack, error: '' }),
}))

const softmax = testPack.concepts.find((item) => item.id === 'softmax')!

function makeWrapper(api: Partial<RecordActionsApi>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <RecordActionsInnerProvider value={api as RecordActionsApi}>{children}</RecordActionsInnerProvider>
  }
}

describe('useQuickCheckFlow', () => {
  it('opens the quiz only when the learner asks for it', () => {
    const { result } = renderHook(() => useQuickCheckFlow(), {
      wrapper: makeWrapper({
        cardApplyReview: vi.fn(),
        learnEnsureCardsForConcept: vi.fn().mockResolvedValue([]),
        studyMarkDone: vi.fn().mockResolvedValue(null),
      }),
    })
    expect(result.current.pending).toBeNull()
    act(() => result.current.start(softmax))
    expect(result.current.pending?.concept.id).toBe('softmax')
  })

  it('cancel closes without creating cards or marking the concept done', () => {
    const learnEnsureCardsForConcept = vi.fn().mockResolvedValue([])
    const studyMarkDone = vi.fn().mockResolvedValue(null)
    const { result } = renderHook(() => useQuickCheckFlow(), {
      wrapper: makeWrapper({ cardApplyReview: vi.fn(), learnEnsureCardsForConcept, studyMarkDone }),
    })
    act(() => result.current.start(softmax))
    act(() => result.current.cancel())
    expect(result.current.pending).toBeNull()
    expect(learnEnsureCardsForConcept).not.toHaveBeenCalled()
    expect(studyMarkDone).not.toHaveBeenCalled()
  })

  it('complete creates the cards, grades the answers, and marks the concept done', async () => {
    const cards = softmax.cards.map((card, index) => ({ id: `card_${index}`, learnRef: `softmax#card:c${index}`, front: card.front, back: card.back }))
    const cardApplyReview = vi.fn().mockResolvedValue(null)
    const learnEnsureCardsForConcept = vi.fn().mockResolvedValue(cards)
    const studyMarkDone = vi.fn().mockResolvedValue(null)
    const { result } = renderHook(() => useQuickCheckFlow(), {
      wrapper: makeWrapper({ cardApplyReview, learnEnsureCardsForConcept, studyMarkDone }),
    })
    act(() => result.current.start(softmax))
    await act(async () => {
      await result.current.complete([{ learnRef: 'softmax#card:c0', grade: 'good' }])
    })
    expect(learnEnsureCardsForConcept).toHaveBeenCalledWith(softmax, { glossary: expect.any(Array), contrasts: expect.any(Array) })
    expect(cardApplyReview).toHaveBeenCalledWith(at(cards, 0).id, 'good')
    expect(studyMarkDone).toHaveBeenCalledWith('softmax')
    expect(result.current.pending).toBeNull()
  })
  it('saves a finished quick check once, however often it is pressed while it saves', async () => {
    const cards = [{ id: 'card_0', learnRef: 'softmax#card:c0' }]
    // The first write waits, as a slow vault does, so a second press arrives while the first is saving.
    const waiting: Array<() => void> = []
    const learnEnsureCardsForConcept = vi.fn().mockImplementation(() => new Promise((resolve) => { waiting.push(() => resolve(cards)) }))
    const cardApplyReview = vi.fn().mockResolvedValue(null)
    const studyMarkDone = vi.fn().mockResolvedValue(null)
    const { result } = renderHook(() => useQuickCheckFlow(), {
      wrapper: makeWrapper({ cardApplyReview, learnEnsureCardsForConcept, studyMarkDone }),
    })
    act(() => result.current.start(softmax))
    let first = Promise.resolve()
    let second = Promise.resolve()
    act(() => {
      first = result.current.complete([{ learnRef: 'softmax#card:c0', grade: 'good' }])
      second = result.current.complete([{ learnRef: 'softmax#card:c0', grade: 'good' }])
    })
    expect(result.current.saving).toBe(true)
    await act(async () => {
      for (const release of waiting.splice(0)) release()
      await Promise.all([first, second])
    })
    expect(learnEnsureCardsForConcept).toHaveBeenCalledTimes(1)
    expect(cardApplyReview).toHaveBeenCalledTimes(1)
    expect(studyMarkDone).toHaveBeenCalledTimes(1)
    expect(result.current.saving).toBe(false)
    expect(result.current.pending).toBeNull()
  })
})
