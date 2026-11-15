import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  beginReviewSession,
  resetReviewSessionStore,
  reviewSessionStoreViolation,
  useReviewSessionStore,
} from './reviewSessionStore'

function emptySession() {
  return {
    session: null,
    cardsById: new Map(),
    startedAt: 0,
    ended: false,
    practice: false,
    grades: [] as const,
    snapshots: [] as const,
    missedIds: [] as const,
  }
}

describe('review session store guards', () => {
  it('rejects an empty session that still holds a practice pass or a missed card', () => {
    const base = emptySession()
    expect(reviewSessionStoreViolation({ ...base, practice: true })).toMatch(/empty review/)
    expect(reviewSessionStoreViolation({ ...base, missedIds: ['card_a'] })).toMatch(/empty review/)
  })

  it('tells a subscriber when a legal session is published', () => {
    resetReviewSessionStore()
    const seen = renderHook(() => useReviewSessionStore())
    expect(seen.result.current.session).toBeNull()
    act(() => beginReviewSession(['card_a'], []))
    expect(seen.result.current.session?.queueIds).toEqual(['card_a'])
    seen.unmount()
    resetReviewSessionStore()
  })
})
