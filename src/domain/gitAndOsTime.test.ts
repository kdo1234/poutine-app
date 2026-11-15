import { describe, expect, it } from 'vitest'
import { gitTime, gitTimeIso, osTime, osTimeIso } from './gitAndOsTime'

describe('git and OS times', () => {
  it('writes a git commit second as UTC with zero milliseconds', () => {
    expect(gitTimeIso(gitTime(1_791_870_929))).toBe('2026-10-13T05:55:29.000Z')
    expect(gitTimeIso(gitTime(1_791_870_929.9))).toBe('2026-10-13T05:55:29.000Z')
  })

  it('writes an OS file time with its real milliseconds', () => {
    expect(osTimeIso(osTime(new Date(1_791_870_929_123)))).toBe('2026-10-13T05:55:29.123Z')
  })
})
