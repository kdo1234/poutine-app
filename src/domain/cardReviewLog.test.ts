import { describe, expect, it } from 'vitest'
import {
  appendCardReviewLogEntry,
  cardReviewLogHas,
  cardReviewLogUnreadableMessage,
  parseCardReviewLog,
} from './cardReviewLog'

describe('parseCardReviewLog', () => {
  it('is empty for unset, blank, or unparseable input', () => {
    expect(parseCardReviewLog(undefined)).toEqual([])
    expect(parseCardReviewLog('')).toEqual([])
    expect(parseCardReviewLog('not json')).toEqual([])
    expect(parseCardReviewLog('{}')).toEqual([])
    expect(parseCardReviewLog('[]')).toEqual([])
  })

  it('keeps every entry with a string at and a known grade, whatever its scheduler says (LR7)', () => {
    const raw = JSON.stringify([
      { at: '2026-07-07T09:00:00.000Z', grade: 'good' },
      { at: '2026-07-07T10:00:00.000Z', grade: 'hard', scheduler: 'retired-scheduler' },
      { at: '2026-07-07T11:00:00.000Z', grade: 'easy' },
      { at: '2026-07-08T09:00:00.000Z', grade: 'bogus' },
      { grade: 'good' },
      'not an object',
    ])
    expect(parseCardReviewLog(raw)).toEqual([
      { at: '2026-07-07T09:00:00.000Z', grade: 'good' },
      { at: '2026-07-07T10:00:00.000Z', grade: 'hard', scheduler: 'retired-scheduler' },
      { at: '2026-07-07T11:00:00.000Z', grade: 'easy' },
    ])
  })
})

describe('appendCardReviewLogEntry', () => {
  it('appends without disturbing earlier entries', () => {
    const first = appendCardReviewLogEntry(undefined, { at: '2026-07-07T09:00:00.000Z', grade: 'good' })
    const second = appendCardReviewLogEntry(first, { at: '2026-07-08T09:00:00.000Z', grade: 'again' })
    expect(parseCardReviewLog(second)).toEqual([
      { at: '2026-07-07T09:00:00.000Z', grade: 'good' },
      { at: '2026-07-08T09:00:00.000Z', grade: 'again' },
    ])
  })

  it('keeps every element the log held, entries it cannot read too, and never truncates (LR7)', () => {
    const held = [{ at: '2026-07-07T09:00:00.000Z', grade: 'bogus' }, 'note', ...Array.from({ length: 1200 }, (_, index) => ({ at: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`, grade: 'good' }))]
    const next = JSON.parse(appendCardReviewLogEntry(JSON.stringify(held), { at: '2026-07-08T09:00:00.000Z', grade: 'again' }))
    expect(next).toEqual([...held, { at: '2026-07-08T09:00:00.000Z', grade: 'again' }])
  })

  it.each(['not json', '{}', '"text"'])('refuses an unreadable log (%s) instead of wiping it (FR37)', (raw) => {
    expect(() => appendCardReviewLogEntry(raw, { at: '2026-07-08T09:00:00.000Z', grade: 'good' })).toThrow(cardReviewLogUnreadableMessage)
  })
})

describe('cardReviewLogHas', () => {
  it('finds a review by its instant and grade', () => {
    const raw = JSON.stringify([{ at: '2026-07-07T09:00:00.000Z', grade: 'good' }])
    expect(cardReviewLogHas(raw, '2026-07-07T09:00:00.000Z', 'good')).toBe(true)
    expect(cardReviewLogHas(raw, '2026-07-07T09:00:00.000Z', 'again')).toBe(false)
    expect(cardReviewLogHas(raw, '2026-07-08T09:00:00.000Z', 'good')).toBe(false)
  })
})
