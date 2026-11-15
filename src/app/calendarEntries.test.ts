import { describe, expect, it, vi } from 'vitest'
import type { CalendarIndexRow } from '../domain/calendarModel'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { buildCalendarEntries, calendarSummary } from './calendarEntries'
import { calendarKinds } from './calendarKinds'
import type { CalendarEntryContext } from './kindHooks/kindHooks'

const person = { id: 'person_1', name: 'Riley', exists: true }
const common = { name: 'Thing', title: 'Thing', pinned: false, archived: false, assignees: [], participants: [person], people: [person], fields: {}, bodyLength: 0, excerpt: '', status: 'open', createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-01T10:00:00.000Z' }
const rowFor = (kind: ObjectKind) => {
  const dateField = objectSchemas[kind].calendar?.dateField
  return { ...common, id: `${kind}_1`, ...(dateField ? { [dateField]: '2026-06-10' } : {}) }
}
const context = (without?: string): CalendarEntryContext => ({
  rowsById: Object.fromEntries(calendarKinds.map((kind) => [kind, new Map(kind === without ? [] : [[`${kind}_1`, rowFor(kind)]])])) as never,
  taskListToday: '2026-06-15',
  openEntry: vi.fn(),
})
const rows: CalendarIndexRow[] = calendarKinds.map((kind) => ({ kind, id: `${kind}_1`, date: '2026-06-10' }))

describe('calendarEntries', () => {
  it("every calendar kind's row becomes its entry", () => {
    const ctx = context()
    const entries = buildCalendarEntries(rows, ctx)
    expect(entries.map((entry) => entry.kind)).toEqual(calendarKinds)
    entries[0]?.open()
    expect(ctx.openEntry).toHaveBeenCalledWith('task', 'task_1', undefined)
    expect(entries[0]?.overdue).toBe(true)
  })

  it('an entry whose row is missing is dropped', () => {
    expect(buildCalendarEntries(rows, context('note')).map((entry) => entry.kind)).toEqual(calendarKinds.filter((kind) => kind !== 'note'))
  })

  it('the summary counts each kind in calendar order, overdue after its kind', () => {
    const entries = buildCalendarEntries(rows, context())
    const summary = calendarKinds.flatMap((kind) => [
      `1 ${kind}`,
      ...(entries.some((entry) => entry.kind === kind && entry.overdue) ? ['1 overdue'] : []),
    ]).join(' · ')
    expect(calendarSummary(entries)).toBe(summary)
  })
})
