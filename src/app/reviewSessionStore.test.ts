import { describe, expect, it } from 'vitest'
import { startReviewSession } from '../domain/flashcardReviewSession'
import {
  beginReviewSession,
  gradeReviewSession,
  publishReviewSessionState,
  resetReviewSessionStore,
  reviewSessionStoreViolation,
  undoReviewSessionStep,
} from './reviewSessionStore'

describe('review session store invariants', () => {
  it('keeps a grade paired with its undo snapshot', () => {
    resetReviewSessionStore()
    beginReviewSession(['card_a'], [])
    gradeReviewSession('good')
    expect(undoReviewSessionStep()?.grade).toBe('good')
    resetReviewSessionStore()
  })

  it('reports an empty session that still holds an end, and a grade list with no snapshot', () => {
    const empty = {
      session: null,
      cardsById: new Map(),
      startedAt: 0,
      ended: false,
      practice: false,
      grades: [],
      snapshots: [],
      missedIds: [],
    }
    expect(reviewSessionStoreViolation(empty)).toBeNull()
    expect(reviewSessionStoreViolation({ ...empty, ended: true })).toMatch(/empty review/)
    expect(reviewSessionStoreViolation({
      ...empty,
      session: startReviewSession(['card_a']),
      grades: [{ cardId: 'card_a', grade: 'good' }],
    })).toMatch(/different lengths/)
    expect(() => publishReviewSessionState({ ...empty, ended: true })).toThrow(/Review session store invariant: an empty review/)
  })
})
