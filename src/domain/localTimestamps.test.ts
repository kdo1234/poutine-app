import { describe, expect, it } from 'vitest'
import { localCompactDateTime } from './localTimestamps'

describe('local compact timestamps', () => {
  it('formats compact timestamps in the local timezone', () => {
    const lateEvening = new Date(2026, 4, 12, 22, 30, 15)
    expect(localCompactDateTime(lateEvening)).toBe('260512_223015')
    expect(localCompactDateTime(lateEvening, '-')).toBe('260512-223015')

    const earlyMorning = new Date(2026, 4, 13, 2, 30, 15)
    expect(localCompactDateTime(earlyMorning)).toBe('260513_023015')
    expect(localCompactDateTime(earlyMorning, '-')).toBe('260513-023015')
  })
})
