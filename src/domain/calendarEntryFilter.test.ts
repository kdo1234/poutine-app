import { describe, expect, it } from 'vitest'
import { filterCalendarEntries } from './calendarEntryFilter'

const entries = [
  { title: 'Standup meeting', meta: 'Task · 9:00 AM' },
  { title: 'Lunch with Sam', meta: 'Event · 12:30 PM' },
  { title: 'Write report', meta: undefined },
]

describe('filterCalendarEntries', () => {
  it('matches against the entry title', () => {
    expect(filterCalendarEntries(entries, 'report').map((e) => e.title)).toEqual(['Write report'])
  })

  it('matches against the meta line', () => {
    expect(filterCalendarEntries(entries, '12:30').map((e) => e.title)).toEqual(['Lunch with Sam'])
  })

  it('returns nothing when no entry matches', () => {
    expect(filterCalendarEntries(entries, 'nonexistent')).toEqual([])
  })

  it('is case-insensitive', () => {
    expect(filterCalendarEntries(entries, 'STANDUP').map((e) => e.title)).toEqual(['Standup meeting'])
  })

  it('returns all entries for an empty or whitespace-only query', () => {
    expect(filterCalendarEntries(entries, '')).toHaveLength(entries.length)
    expect(filterCalendarEntries(entries, '   ')).toHaveLength(entries.length)
  })

  it('does not mutate the original array', () => {
    const copy = [...entries]
    filterCalendarEntries(entries, 'report')
    expect(entries).toEqual(copy)
  })

  it('tolerates entries with a missing meta line', () => {
    expect(filterCalendarEntries(entries, 'write').map((e) => e.title)).toEqual(['Write report'])
  })
})
