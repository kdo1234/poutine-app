import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import type { ReadModelView } from '../services/readModel/client/types'
import { nodeTestIndex } from '../test/readModelTestDb'
import { fakeReadModelView, ReadModelTestProvider } from '../test/readModelTestClient'
import * as flashcardReviewModel from './flashcardReviewModel'
import * as readModelHooks from './readModel/hooks'
import { dueCardsLabel, useDueCards } from './useDueCards'
import { at } from '../test/at';

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('useDueCards — one owner of the due count (badges agree, K8)', () => {
  it('counts the due cards of the window read model once they arrive', async () => {
    const index = nodeTestIndex()
    index.indexWorkspaceDelta({ root: '', objects: [
      createBlankObjectRecord('card', { id: 'card_due', front: 'Q', back: 'A', dueDate: '2000-01-01' }),
      createBlankObjectRecord('card', { id: 'card_later', front: 'Q', back: 'A', dueDate: '2999-01-01' }),
    ] })
    const wrapper = ({ children }: { children: ReactNode }) => <ReadModelTestProvider index={index}>{children}</ReadModelTestProvider>
    const { result } = renderHook(() => useDueCards('learn').count, { wrapper })
    await waitFor(() => expect(result.current).toEqual({ availability: 'ready', count: 1 }))
  })

  it('queries once per read-model answer and day, not on every shell render', () => {
    const ready = { availability: 'ready' as const, count: 3 }
    const query = vi.spyOn(flashcardReviewModel, 'queryDueCardCount').mockReturnValue(ready)
    let view: ReadModelView = fakeReadModelView({})
    vi.spyOn(readModelHooks, 'useReadModelView').mockImplementation(() => view)
    const { result, rerender } = renderHook(() => useDueCards().count)
    expect(result.current).toEqual(ready)
    for (let render = 0; render < 20; render += 1) rerender()
    expect(query).toHaveBeenCalledTimes(1)

    view = fakeReadModelView({})
    rerender()
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('re-queries when Learn\'s day changes (cards become due at 4, not at midnight, LR13)', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(2026, 8, 27, 3, 59))
    const query = vi.spyOn(flashcardReviewModel, 'queryDueCardCount').mockReturnValue({ availability: 'ready', count: 1 })
    const view = fakeReadModelView({})
    vi.spyOn(readModelHooks, 'useReadModelView').mockImplementation(() => view)
    const { rerender } = renderHook(() => useDueCards().count)
    act(() => { vi.advanceTimersByTime(2 * 60_000) })
    rerender()
    expect(query).toHaveBeenCalledTimes(2)
    expect(at(query.mock.calls, 0)[1]).toBe('2026-09-26')
    expect(at(query.mock.calls, 1)[1]).toBe('2026-09-27')
  })

  it('counts every due card whatever the deck filter, and says when a filter narrows the queue', () => {
    const count = { availability: 'ready' as const, count: 12 }
    expect(dueCardsLabel({ count, queue: { rows: [], totalCount: 4, error: '' } }, 'learn')).toBe('12 due · 4 in this deck')
    expect(dueCardsLabel({ count, queue: { rows: [], totalCount: 12, error: '' } }, 'all')).toBe('12 due')
    expect(dueCardsLabel({ count: { availability: 'loading' }, queue: { rows: [], totalCount: 0, error: '' } }, 'all')).toBeNull()
  })
})
