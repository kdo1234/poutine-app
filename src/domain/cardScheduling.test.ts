import { describe, expect, it } from 'vitest'
import { averageCardRecall, cardRecall, cardReviewElapsedDays, cardStrengthDays, dateKeyForInstant, isLeechCard, LEECH_LAPSES, leechTagPatch, cardFsrsGradeOutcomes, scheduleCardReview as scheduleCardReviewOrNoOp, type CardMemoryFields } from './cardScheduling'
import { learnDayKey } from './learnDayStart'
import { cardReviewLogUnreadableMessage } from './cardReviewLog'
import { addDaysToDateKey } from './dateKeys'
import { fsrsInitialDifficulty, fsrsNextMemory, type FsrsMemory } from './fsrs'
import { at } from '../test/at';

const reviewedAt = new Date(2026, 6, 7, 9, 0)
const newCard: CardMemoryFields = { intervalDays: 0, repetitions: 0 }

/** A review that is not already in the card's log (null is the no-op of a repeated review). */
function scheduleCardReview(...args: Parameters<typeof scheduleCardReviewOrNoOp>) {
  const patch = scheduleCardReviewOrNoOp(...args)
  if (!patch) throw new Error('expected the review to apply')
  return patch
}

describe('scheduleCardReview — FSRS', () => {
  it('first review: initial stability and difficulty, interval 3 days for Good', () => {
    const patch = scheduleCardReview(newCard, 'good', { todayKey: '2026-07-07', reviewedAt })
    expect(patch).toMatchObject({
      fsrsStability: 3.173,
      // Full precision, never rounded (LR9).
      fsrsDifficulty: fsrsInitialDifficulty(3),
      fsrsState: 'review',
      intervalDays: 3,
      dueDate: '2026-07-10',
      repetitions: 1,
      lapses: 0,
    })
    expect(patch.fsrsLastReview).toBe(reviewedAt.toISOString())
  })

  it('second review on its due day follows the FSRS-5 reference (S 3.173 → 10.7389, 11 days)', () => {
    const first = scheduleCardReview(newCard, 'good', { todayKey: '2026-07-07', reviewedAt })
    const second = scheduleCardReview({ ...newCard, ...first }, 'good', {
      todayKey: '2026-07-10',
      reviewedAt: new Date(2026, 6, 10, 9, 0),
    })
    expect(second.fsrsStability).toBeCloseTo(10.7389, 3)
    const preview = cardFsrsGradeOutcomes({ ...newCard, ...first }, '2026-07-10')[3]
    expect(second.intervalDays).toBe(preview.intervalDays)
    expect(second.dueDate).toBe(addDaysToDateKey('2026-07-10', preview.intervalDays))
    // The literals the FSRS-5 reference gives, so a drift in the algorithm moves the preview and fails here (T965, T966).
    expect(second.intervalDays).toBe(11)
    expect(second.dueDate).toBe('2026-07-21')
  })

  it('Again: learning for a new card (no lapse, LR8), relearning for a card in review (a lapse)', () => {
    const fresh = scheduleCardReview(newCard, 'again', { todayKey: '2026-07-07', reviewedAt })
    expect(fresh).toMatchObject({ fsrsState: 'learning', intervalDays: 1, lapses: 0, repetitions: 0 })
    const learning = scheduleCardReview({ ...newCard, ...fresh }, 'again', { todayKey: '2026-07-07', reviewedAt: new Date(2026, 6, 7, 9, 5) })
    expect(learning).toMatchObject({ fsrsState: 'relearning', lapses: 0 })
    const inReview: CardMemoryFields = {
      ...newCard,
      repetitions: 3,
      intervalDays: 11,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: new Date(2026, 5, 26, 9, 0).toISOString(),
    }
    const lapsed = scheduleCardReview(inReview, 'again', { todayKey: '2026-07-07', reviewedAt })
    expect(lapsed.fsrsState).toBe('relearning')
    expect(lapsed.lapses).toBe(1)
    expect(lapsed.fsrsStability).toBeLessThan(10.7389)

    // An Again on a card that is not in review keeps the lapses it already carries (T1094).
    const againOnLapsedNew = scheduleCardReview({ ...newCard, lapses: 2 }, 'again', { todayKey: '2026-07-07', reviewedAt })
    expect(againOnLapsedNew.lapses).toBe(2)
  })

  it('the Again that reaches the leech line tags the card leech once (T1092, T1093)', () => {
    const inReview: CardMemoryFields = {
      ...newCard,
      repetitions: 3,
      intervalDays: 11,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: new Date(2026, 5, 26, 9, 0).toISOString(),
      lapses: LEECH_LAPSES - 1,
    }
    const patch = scheduleCardReview(inReview, 'again', { todayKey: '2026-07-07', reviewedAt })
    expect(patch.lapses).toBe(LEECH_LAPSES)
    expect(isLeechCard(patch)).toBe(true)
    expect(patch.tags).toContain('leech')
    expect(isLeechCard(scheduleCardReview({ ...inReview, lapses: LEECH_LAPSES - 2 }, 'again', { todayKey: '2026-07-07', reviewedAt }))).toBe(false)
    expect(leechTagPatch(undefined, LEECH_LAPSES - 1)).toEqual({})
    expect(leechTagPatch(['a', 'b'], LEECH_LAPSES)).toEqual({ tags: ['a', 'b', 'leech'] })
    expect(leechTagPatch(['a', 'leech'], LEECH_LAPSES)).toEqual({ tags: ['a', 'leech'] })
  })
})

describe('scheduleCardReview — review-history log', () => {
  it('appends one entry per review and never erases earlier entries', () => {
    const first = scheduleCardReview(newCard, 'good', { todayKey: '2026-07-07', reviewedAt })
    expect(JSON.parse(first.reviewLog)).toEqual([{ at: reviewedAt.toISOString(), grade: 'good', day: '2026-07-07', elapsedDays: 0 }])

    const secondReviewedAt = new Date(2026, 6, 8, 9, 0)
    const second = scheduleCardReview({ ...newCard, ...first }, 'again', {
      todayKey: '2026-07-08',
      reviewedAt: secondReviewedAt,
    })
    expect(JSON.parse(second.reviewLog)).toEqual([
      { at: reviewedAt.toISOString(), grade: 'good', day: '2026-07-07', elapsedDays: 0 },
      { at: secondReviewedAt.toISOString(), grade: 'again', day: '2026-07-08', elapsedDays: 1 },
    ])
  })
})

describe('recall', () => {
  it('uses FSRS retrievability for an FSRS card, otherwise the interval fraction', () => {
    const fsrsCard: CardMemoryFields = {
      ...newCard,
      repetitions: 1,
      fsrsStability: 10,
      fsrsState: 'review',
      fsrsLastReview: new Date(2026, 6, 1, 9, 0).toISOString(),
    }
    expect(cardRecall(fsrsCard, '2026-07-11')).toBeCloseTo(0.9, 6)
    expect(cardRecall(fsrsCard, '2026-07-01')).toBe(1)
    expect(cardRecall({ ...newCard, repetitions: 2, intervalDays: 6, lastReviewedAt: 'x' }, '2026-07-11')).toBeCloseTo(6 / 21, 10)
    expect(cardRecall({ ...newCard, repetitions: 5, intervalDays: 60 }, '2026-07-11')).toBe(1)
    expect(cardRecall(newCard, '2026-07-11')).toBe(0)
    expect(averageCardRecall([], '2026-07-11')).toBeNull()
    expect(averageCardRecall([newCard, { ...newCard, repetitions: 5, intervalDays: 60 }], '2026-07-11')).toBe(0.5)
    expect(cardStrengthDays(fsrsCard)).toBe(10)
    expect(cardStrengthDays({ ...newCard, intervalDays: 6 })).toBe(0)
  })
})

// Mutation-testing gaps (npm run test:mutation -- --only fsrs): which prior memory a
// review starts from, the day math it relies on, and the recall/strength fallbacks.
describe('FSRS review — the memory a review starts from', () => {
  const todayKey = '2026-07-10'
  const today = new Date(2026, 6, 10, 9, 0)
  const threeDaysAgo = new Date(2026, 6, 7, 9, 0).toISOString()
  const review = (card: CardMemoryFields, grade: 'again' | 'good' = 'good') => scheduleCardReview(card, grade, { todayKey, reviewedAt: today })
  const expectedFrom = (memory: FsrsMemory | null, elapsedDays: number) => {
    const next = fsrsNextMemory(memory, 3, elapsedDays)
    return { fsrsStability: next.stability, fsrsDifficulty: next.difficulty }
  }
  const live: CardMemoryFields = { intervalDays: 3, repetitions: 2, fsrsStability: 2, fsrsDifficulty: 5, fsrsState: 'review', fsrsLastReview: threeDaysAgo }

  it('continues a live FSRS memory in any live state, from its last FSRS review', () => {
    for (const fsrsState of ['learning', 'review', 'relearning']) {
      expect(review({ ...live, fsrsState })).toMatchObject(expectedFrom({ stability: 2, difficulty: 5 }, 3))
    }
    expect(review({ ...live, fsrsLastReview: undefined, lastReviewedAt: threeDaysAgo })).toMatchObject(expectedFrom({ stability: 2, difficulty: 5 }, 3))
    expect(review({ ...live, fsrsLastReview: undefined, lastReviewedAt: undefined })).toMatchObject(expectedFrom({ stability: 2, difficulty: 5 }, 2))
    expect(review({ ...live, fsrsStability: 7.4, fsrsLastReview: undefined })).toMatchObject(expectedFrom({ stability: 7.4, difficulty: 5 }, 7))
  })

  it('does not treat a new-state card, or one without stability or difficulty, as a live memory', () => {
    const seeded = expectedFrom(null, 0)
    const withHistory = { ...live, lastReviewedAt: threeDaysAgo }
    expect(review({ ...withHistory, fsrsState: 'new' })).toMatchObject(seeded)
    expect(review({ ...withHistory, fsrsStability: 0 })).toMatchObject(seeded)
    expect(review({ ...withHistory, fsrsDifficulty: 0 })).toMatchObject(seeded)
  })

  it('starts a card with an interval but no stability from the first-review path', () => {
    const plain = { intervalDays: 6, repetitions: 2, lastReviewedAt: threeDaysAgo }
    expect(review(plain)).toMatchObject(expectedFrom(null, 0))
    expect(review(plain, 'again').fsrsState).toBe('learning')
  })

  it('counts repetitions up from a whole, non-negative number', () => {
    expect(review({ ...newCard, repetitions: 3 }).repetitions).toBe(4)
    expect(review({ ...newCard, repetitions: -2 }).repetitions).toBe(1)
    expect(review({ ...newCard, repetitions: 3 }, 'again').repetitions).toBe(0)
  })
})

describe('card day math, leeches, recall and strength', () => {
  it('reads only ISO instants, by the Learn day', () => {
    expect(dateKeyForInstant(undefined)).toBe('')
    expect(dateKeyForInstant('')).toBe('')
    expect(dateKeyForInstant('not a date')).toBe('')
    expect(dateKeyForInstant(new Date(2026, 6, 7, 9, 0).toISOString())).toBe('2026-07-07')
    // Learn's day starts at 4 (LR13): 03:59 is still the day before.
    expect(dateKeyForInstant(new Date(2026, 6, 8, 3, 59).toISOString())).toBe('2026-07-07')
    expect(dateKeyForInstant(new Date(2026, 6, 8, 4, 0).toISOString())).toBe('2026-07-08')
  })

  it.each([
    // LR13: a review at 23:50 then 00:10 is one Learn day (elapsed 0, the short-term formula), not elapsed 1.
    { second: new Date(2026, 6, 8, 0, 10), elapsed: 0 },
    { second: new Date(2026, 6, 8, 3, 59), elapsed: 0 },
    { second: new Date(2026, 6, 8, 4, 0), elapsed: 1 },
  ])('counts the days since a 23:50 review by the Learn day ($second)', ({ second, elapsed }) => {
    const card: CardMemoryFields = { intervalDays: 0, repetitions: 1, fsrsStability: 1, fsrsDifficulty: 5, fsrsState: 'review', fsrsLastReview: new Date(2026, 6, 7, 23, 50).toISOString() }
    expect(cardReviewElapsedDays(card, learnDayKey(second))).toBe(elapsed)
  })

  it('makes a leech from the eighth lapse (K7)', () => {
    expect(isLeechCard({})).toBe(false)
    expect(isLeechCard({ lapses: 7 })).toBe(false)
    expect(isLeechCard({ lapses: 8 })).toBe(true)
  })

  it('uses FSRS recall for an FSRS card with stability, otherwise the interval fraction', () => {
    const today = '2026-07-10'
    const lastReviewedAt = new Date(2026, 6, 10, 8, 0).toISOString()
    expect(cardRecall({ ...newCard, fsrsStability: 5, lastReviewedAt, intervalDays: 7, repetitions: 1 }, today)).toBe(1)
    expect(cardRecall({ ...newCard, fsrsStability: 0, lastReviewedAt, intervalDays: 7, repetitions: 1 }, today)).toBeCloseTo(7 / 21, 10)
    expect(cardRecall({ ...newCard, intervalDays: 7, repetitions: 0 }, today)).toBe(0)
    expect(cardRecall({ ...newCard, intervalDays: 7, repetitions: 0, lastReviewedAt }, today)).toBeCloseTo(7 / 21, 10)
    expect(cardRecall({ ...newCard, intervalDays: 42, repetitions: 4, lastReviewedAt }, today)).toBe(1)
    expect(cardStrengthDays({ ...newCard, fsrsStability: 4, intervalDays: 9 })).toBe(4)
    expect(cardStrengthDays({ ...newCard, fsrsStability: 0, intervalDays: 9 })).toBe(0)
  })
})

describe('scheduleCardReview — one review applied once (LR6) and a log never wiped (LR7, FR37)', () => {
  it('is a no-op when the log already holds this review\'s instant and grade', () => {
    const first = scheduleCardReview(newCard, 'good', { todayKey: '2026-07-07', reviewedAt })
    expect(scheduleCardReviewOrNoOp({ ...newCard, ...first }, 'good', { todayKey: '2026-07-07', reviewedAt })).toBeNull()
    expect(scheduleCardReviewOrNoOp({ ...newCard, ...first }, 'again', { todayKey: '2026-07-07', reviewedAt })).not.toBeNull()
  })

  it('refuses a card whose reviewLog is not JSON instead of reviewing it and wiping its history', () => {
    expect(() => scheduleCardReviewOrNoOp({ ...newCard, reviewLog: 'not json' }, 'good', { todayKey: '2026-07-07', reviewedAt }))
      .toThrow(cardReviewLogUnreadableMessage)
  })
})

describe('FSRS grade outcomes — Hard < Good < Easy (LR10) and stored memory in range (FR38)', () => {
  const todayKey = '2026-07-10'
  const today = new Date(2026, 6, 10, 9, 0)
  const live: CardMemoryFields = { intervalDays: 1, repetitions: 1, fsrsStability: 1, fsrsDifficulty: 5, fsrsState: 'review', fsrsLastReview: new Date(2026, 6, 10, 8, 0).toISOString() }
  const intervals = (card: CardMemoryFields) => {
    const outcomes = cardFsrsGradeOutcomes(card, todayKey)
    return [outcomes[1].intervalDays, outcomes[2].intervalDays, outcomes[3].intervalDays, outcomes[4].intervalDays]
  }

  it('orders a same-day review whose rounded intervals tie (1 / 1 / 2 before ordering)', () => {
    expect(intervals(live)).toEqual([1, 1, 2, 3])
    expect(scheduleCardReview(live, 'good', { todayKey, reviewedAt: today }).intervalDays).toBe(2)
    expect(scheduleCardReview(live, 'easy', { todayKey, reviewedAt: today }).intervalDays).toBe(3)
  })

  it('keeps Hard <= Good < Easy for new and reviewed cards alike', () => {
    for (const card of [newCard, live, { ...live, fsrsLastReview: new Date(2026, 5, 1).toISOString(), fsrsStability: 30 }]) {
      const goodSource = intervals(card)
      const [, hard, , ] = goodSource
      const good = at(goodSource, 2)
      const easy = at(goodSource, 3)
      expect(hard).toBeLessThanOrEqual(good)
      expect(good).toBeLessThan(easy)
    }
  })

  it.each([
    ['diff99', { fsrsDifficulty: 99 }, { fsrsDifficulty: 10 }],
    ['hugeStab', { fsrsStability: 1e12 }, { fsrsStability: 36500 }],
  ] as const)('reads %s as the nearest in-range memory', (_name, outOfRange, inRange) => {
    const reviewed = { ...live, fsrsLastReview: new Date(2026, 5, 1).toISOString() }
    for (const grade of ['again', 'easy'] as const) {
      const options = { todayKey, reviewedAt: today }
      const { reviewLog: _a, ...got } = scheduleCardReview({ ...reviewed, ...outOfRange }, grade, options)
      const { reviewLog: _b, ...want } = scheduleCardReview({ ...reviewed, ...inRange }, grade, options)
      expect(got).toEqual(want)
    }
    const again = scheduleCardReview({ ...reviewed, fsrsDifficulty: 99 }, 'again', { todayKey, reviewedAt: today })
    const easy = scheduleCardReview({ ...reviewed, fsrsDifficulty: 99 }, 'easy', { todayKey, reviewedAt: today })
    expect(again.intervalDays).toBeLessThan(easy.intervalDays)
  })
})
