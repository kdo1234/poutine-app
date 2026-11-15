import { describe, expect, it } from 'vitest'
import {
  advanceAfterGrade,
  currentReviewCardId,
  removeCardFromSession,
  revealCurrentCard,
  relearnGap,
  reviewSessionProgressLabel,
  reviewSessionSummary,
  reviewSessionViolation,
  startReviewSession,
} from './flashcardReviewSession'

describe('flashcard review session model', () => {
  it('starts with the deduped due queue and nothing revealed', () => {
    const session = startReviewSession(['card_a', 'card_b', 'card_a', 'card_c'])
    expect(session.queueIds).toEqual(['card_a', 'card_b', 'card_c'])
    expect(session.totalCount).toBe(3)
    expect(session.revealed).toBe(false)
    expect(currentReviewCardId(session)).toBe('card_a')
    expect(reviewSessionSummary(session)).toEqual({ reviewed: 0, remaining: 3, done: false, relearning: 0, relearned: 0 })
  })

  it('requires reveal before a grade advances the queue', () => {
    const session = startReviewSession(['card_a', 'card_b'])
    expect(advanceAfterGrade(session)).toBe(session)
    const revealed = revealCurrentCard(session)
    expect(revealed.revealed).toBe(true)
    expect(revealCurrentCard(revealed)).toBe(revealed)
    const advanced = advanceAfterGrade(revealed)
    expect(currentReviewCardId(advanced)).toBe('card_b')
    expect(advanced.revealed).toBe(false)
    expect(advanced.reviewedCount).toBe(1)
  })

  it('reaches the done summary after grading every card', () => {
    let session = startReviewSession(['card_a', 'card_b'])
    session = advanceAfterGrade(revealCurrentCard(session))
    session = advanceAfterGrade(revealCurrentCard(session))
    expect(reviewSessionSummary(session)).toEqual({ reviewed: 2, remaining: 0, done: true, relearning: 0, relearned: 0 })
    expect(currentReviewCardId(session)).toBeNull()
    expect(revealCurrentCard(session)).toBe(session)
    expect(advanceAfterGrade(session)).toBe(session)
  })

  it('removes cards without counting them as reviewed', () => {
    const session = revealCurrentCard(startReviewSession(['card_a', 'card_b', 'card_c']))
    const withoutCurrent = removeCardFromSession(session, 'card_a')
    expect(withoutCurrent.queueIds).toEqual(['card_b', 'card_c'])
    expect(withoutCurrent.revealed).toBe(false)
    expect(withoutCurrent.reviewedCount).toBe(0)
    const withoutLater = removeCardFromSession(session, 'card_c')
    expect(withoutLater.queueIds).toEqual(['card_a', 'card_b'])
    expect(withoutLater.revealed).toBe(true)
    expect(removeCardFromSession(session, 'card_zzz')).toBe(session)
  })

  it('K6: an Again comes back about 5 cards later and relearns until graded otherwise', () => {
    const ids = Array.from({ length: 8 }, (_, index) => `card_${index}`)
    let session = advanceAfterGrade(revealCurrentCard(startReviewSession(ids)), 'again')
    expect(session.queueIds.indexOf('card_0')).toBe(relearnGap)
    expect(reviewSessionProgressLabel(session)).toBe('2 / 8 · 1 relearning')
    for (let index = 0; index < relearnGap; index += 1) session = advanceAfterGrade(revealCurrentCard(session), 'good')
    expect(currentReviewCardId(session)).toBe('card_0')
    // Again a second time: queued again, counted once.
    session = advanceAfterGrade(revealCurrentCard(session), 'again')
    expect(reviewSessionSummary(session)).toMatchObject({ reviewed: 6, relearning: 1, relearned: 1 })
    while (!reviewSessionSummary(session).done) session = advanceAfterGrade(revealCurrentCard(session), 'good')
    expect(reviewSessionSummary(session)).toEqual({ reviewed: 8, remaining: 0, done: true, relearning: 0, relearned: 1 })
  })

  it('rejects a revealed session with no card, a reviewed count past the end, and a relearn id left out of the queue', () => {
    const session = startReviewSession(['card_a'])
    expect(reviewSessionViolation(session)).toBeNull()
    expect(reviewSessionViolation({ ...session, revealed: true, queueIds: [] })).toMatch(/no current card/)
    expect(() => advanceAfterGrade({ ...session, revealed: true, queueIds: [] })).toThrow(/Review session invariant: a revealed review has no current card/)
    expect(reviewSessionViolation({ ...session, reviewedCount: 2 })).toMatch(/outside the session/)
    expect(reviewSessionViolation({ ...session, relearningIds: ['card_missing'] })).toMatch(/not in the queue/)
  })

  it('K6: an Again near the end comes back at the end; the last card relearns at once', () => {
    let session = advanceAfterGrade(revealCurrentCard(startReviewSession(['card_a', 'card_b'])), 'again')
    expect(session.queueIds).toEqual(['card_b', 'card_a'])
    session = advanceAfterGrade(revealCurrentCard(session), 'good')
    session = advanceAfterGrade(revealCurrentCard(session), 'again')
    expect(session.queueIds).toEqual(['card_a'])
    expect(reviewSessionProgressLabel(session)).toBe('2 / 2 · 1 relearning')
  })
})
