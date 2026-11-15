/**
 * Clock-skew chaos for flashcard scheduling (cardScheduling.ts over fsrs.ts and
 * spacedRepetition.ts): one card reviewed in turn on two devices whose clocks are
 * days apart (each review syncs before the next).
 * A review can then be dated before the card's last review, or land "today" on a
 * device that is behind the one that set the due date.
 *
 * After every review: every number is finite and in range (no NaN from a negative
 * elapsed time), the due date is a real date no earlier than the reviewing
 * device's today, recall stays within 0…1 on either device, and the review log is
 * append-only (every earlier entry kept, in order — skew never reorders or drops one).
 */
import { describe, expect, it } from 'vitest'
import { chaosTestTimeout, forEachChaosSeed } from '../test/chaosTesting'
import { cardRecall, cardReviewElapsedDays, scheduleCardReview, type CardMemoryFields } from './cardScheduling'
import { parseCardReviewLog } from './cardReviewLog'
import { reviewGrades } from './spacedRepetition'
import { localDateKey } from './dateKeys'

const hour = 60 * 60_000
const day = 24 * hour

describe('flashcard scheduling under clock skew (chaos)', () => {
  it('stays finite, in range and append-only when two devices with skewed clocks review one card', async () => {
    await forEachChaosSeed('fsrs.clockSkew', { seeds: [1, 2, 3, 4, 5, 3772057402] }, async (random) => {
      const offsets = [random.int(-5, 5) * day + random.int(-12, 12) * hour, random.int(-5, 5) * day + random.int(-12, 12) * hour]
      let real = new Date(2026, 8, 1, 9, 0).getTime()
      let card: CardMemoryFields & { dueDate?: string } = { intervalDays: 0, repetitions: 0 }
      const reviews = random.int(10, 60)
      for (let review = 0; review < reviews; review += 1) {
        const device = random.int(0, 1)
        const deviceNow = new Date(real + (offsets[device] as number))
        const todayKey = localDateKey(deviceNow)
        const grade = random.pick(reviewGrades)
        const before = parseCardReviewLog(card.reviewLog)
        // A repeated (at, grade) is a no-op: the first write's day and elapsed days stay.
        const prior = before.find((entry) => entry.at === deviceNow.toISOString() && entry.grade === grade)
        const elapsedDays = prior?.elapsedDays ?? cardReviewElapsedDays(card, todayKey)
        const reviewDay = prior?.day ?? todayKey
        const patch = scheduleCardReview(card, grade, { todayKey, reviewedAt: deviceNow })
        if (patch) card = { ...card, ...patch }
        const context = `review ${review} on device ${device} (offset ${(offsets[device] as number) / hour} h), ${grade}`

        for (const field of ['intervalDays', 'repetitions', 'lapses'] as const) {
          expect(Number.isFinite(card[field]), `${field} (${context})`).toBe(true)
        }
        expect(card.intervalDays, context).toBeGreaterThanOrEqual(0)
        expect(card.fsrsStability, context).toBeGreaterThan(0)
        expect(Number.isFinite(card.fsrsStability) && Number.isFinite(card.fsrsDifficulty), context).toBe(true)
        expect(card.fsrsDifficulty, context).toBeGreaterThanOrEqual(1)
        expect(card.fsrsDifficulty, context).toBeLessThanOrEqual(10)
        expect(card.dueDate, context).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
        expect((card.dueDate as string) >= todayKey, `due ${card.dueDate} before the reviewer's today ${todayKey} (${context})`).toBe(true)
        for (const offset of offsets) {
          const recall = cardRecall(card, localDateKey(new Date(real + offset)))
          expect(recall >= 0 && recall <= 1, `recall ${recall} (${context})`).toBe(true)
        }
        const after = parseCardReviewLog(card.reviewLog)
        expect(after.slice(0, before.length), `review log is append-only (${context})`).toEqual(before)
        expect(after.at(-1), context).toEqual({ at: deviceNow.toISOString(), grade, day: reviewDay, elapsedDays })

        real += random.int(0, 8) * day + random.int(0, 23) * hour
      }
    })
  }, chaosTestTimeout(60_000))
})
