import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import { useMergedListPaging } from './useMergedListPaging'

describe('useMergedListPaging (M2 step 7)', () => {
  it('grows a list by one cursor page per load more, and starts over when its query changes', () => {
    const { result } = renderHook(() => useMergedListPaging())
    expect(result.current.limitFor('note', 'q1')).toBe(READ_MODEL_MAIN_LIST_LIMIT)
    act(() => { result.current.loadMore('note', 'q1') })
    act(() => { result.current.loadMore('note', 'q1') })
    expect(result.current.limitFor('note', 'q1')).toBe(READ_MODEL_MAIN_LIST_LIMIT * 3)
    expect(result.current.limitFor('task', 'q1')).toBe(READ_MODEL_MAIN_LIST_LIMIT)
    // A new search/filter is a new list: back to the first page.
    expect(result.current.limitFor('note', 'q2')).toBe(READ_MODEL_MAIN_LIST_LIMIT)
    act(() => { result.current.loadMore('note', 'q2') })
    expect(result.current.limitFor('note', 'q2')).toBe(READ_MODEL_MAIN_LIST_LIMIT * 2)
  })
})
