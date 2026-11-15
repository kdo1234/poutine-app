import { describe, expect, it } from 'vitest'
import { reviewSessionViolation, startReviewSession } from './flashcardReviewSession'

describe('reviewSessionViolation', () => {
  it('rejects a reviewed count that is negative or not a whole number', () => {
    const session = startReviewSession(['card_a'])
    expect(reviewSessionViolation({ ...session, reviewedCount: -1 })).toMatch(/outside the session/)
    expect(reviewSessionViolation({ ...session, reviewedCount: 0.5 })).toMatch(/outside the session/)
  })
})
