import { describe, expect, it } from 'vitest'
import { setTimeZoneForTests } from '../domain/dateKeys'
import { noteRecordFixture, paperRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import type { CalendarRowsArgs } from '../services/readModel/queries'
import { calendarKinds, calendarKindToggles } from './calendarKinds'
import { kindHookIfDeclared } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { allCalendarIndexRowOptions, calendarIndexRowsForDate, calendarMonthGridRange, queryCalendarIndexRows, readCalendarRows } from './calendarIndexRows'

const june = { from: '2026-06-01', to: '2026-06-30' }

describe('calendarIndexRows (a bounded read of one date range, READ-1)', () => {
  it('answers nothing without a read model', () => {
    expect(queryCalendarIndexRows(null, allCalendarIndexRowOptions, june)).toEqual([])
  })

  it('reports loading and unavailable instead of an empty range (READ-5)', () => {
    expect(readCalendarRows(null, allCalendarIndexRowOptions, june)).toMatchObject({ rows: [], availability: 'failed' })
    const loading = readCalendarRows(fakeReadModelView({}), allCalendarIndexRowOptions, june)
    expect(loading.availability).toBe('loading')
    expect(loading.rows).toEqual([])
    expect(readCalendarRows(fakeReadModelView({ calendarRows: () => { throw new Error('closed') } }), allCalendarIndexRowOptions, june).availability).toBe('failed')
    const empty = readCalendarRows(fakeReadModelView({ calendarRows: () => ({ rows: [], truncatedKinds: [] }) }), allCalendarIndexRowOptions, june)
    expect(empty).toMatchObject({ rows: [], truncatedKinds: [], availability: 'ready' })
  })

  it("an unchecked kind isn't read", () => {
    const asked: CalendarRowsArgs[] = []
    const view = fakeReadModelView({ calendarRows: (args: CalendarRowsArgs) => { asked.push(args); return { rows: [], truncatedKinds: [] } } })
    readCalendarRows(view, { ...allCalendarIndexRowOptions, kinds: { ...calendarKindToggles(false), transcript: true, paper: true } }, june)
    expect(asked.map((args) => args.kinds.map((entry) => entry.kind))).toEqual([['transcript', 'paper']])
  })

  it('open tasks only reaches the task read and no other', () => {
    const asked: CalendarRowsArgs[] = []
    const view = fakeReadModelView({ calendarRows: (args: CalendarRowsArgs) => { asked.push(args); return { rows: [], truncatedKinds: [] } } })
    readCalendarRows(view, { ...allCalendarIndexRowOptions, openTasksOnly: true }, june)
    const input = { ...allCalendarIndexRowOptions, openTasksOnly: true }
    expect(asked[0]?.kinds).toEqual(calendarKinds.map((kind) => ({
      kind,
      filters: { archive: 'active', ...kindHookIfDeclared(uiHooks, kind, 'calendarRowFilters')?.(input, {}) },
    })))
  })

  it('reads every calendar kind in the range, with the list filters and search, and nothing outside it', async () => {
    const view = testReadModelView(await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_launch1', name: 'Launch prep', dueDate: '2026-06-01', status: 'open' }),
      taskRecordFixture({ id: 'task_launch2', name: 'Launch review', dueDate: '2026-06-02', status: 'done' }),
      taskRecordFixture({ id: 'task_launch3', name: 'Launch later', dueDate: '2026-07-02', status: 'open' }),
      taskRecordFixture({ id: 'task_launch4', name: 'Launch undated', status: 'open' }),
      taskRecordFixture({ id: 'task_other01', name: 'Other', dueDate: '2026-06-03', status: 'open' }),
      transcriptRecordFixture({ id: 'transcript_260602_0900', name: 'Launch sync', date: '2026-06-02' }),
      noteRecordFixture({ id: 'note_launch1', body: '# Launch notes', createdAt: '2026-06-03T17:00:00.000Z' }),
      paperRecordFixture({ id: 'paper_launch1', name: 'Launch paper', date: '2026-06-04' }),
    ]))

    expect(queryCalendarIndexRows(view, { ...allCalendarIndexRowOptions, query: 'launch' }, june)).toEqual([
      { kind: 'task', id: 'task_launch1', date: '2026-06-01' },
      { kind: 'task', id: 'task_launch2', date: '2026-06-02' },
      { kind: 'transcript', id: 'transcript_260602_0900', date: '2026-06-02' },
      { kind: 'note', id: 'note_launch1', date: '2026-06-03' },
      { kind: 'paper', id: 'paper_launch1', date: '2026-06-04' },
    ])
    expect(queryCalendarIndexRows(view, { ...allCalendarIndexRowOptions, query: 'launch', openTasksOnly: true, kinds: { ...calendarKindToggles(false), task: true } }, june)).toEqual([
      { kind: 'task', id: 'task_launch1', date: '2026-06-01' },
    ])
  })

  it('shows every task of a busy month, past the 200-row list bound, ordered by date', async () => {
    const tasks = Array.from({ length: 260 }, (_, n) => taskRecordFixture({ id: `task_busy${String(n).padStart(4, '0')}`, name: `Busy ${n}`, dueDate: `2026-06-${String((n % 30) + 1).padStart(2, '0')}` }))
    // Undated tasks (which a due-date list order puts first) never crowd the month out.
    const undated = Array.from({ length: 220 }, (_, n) => taskRecordFixture({ id: `task_undated${String(n).padStart(4, '0')}`, name: `Undated ${n}` }))
    const view = testReadModelView(await testVaultReadModelOf([...undated, ...tasks]))

    const rows = queryCalendarIndexRows(view, allCalendarIndexRowOptions, june)
    expect(rows).toHaveLength(260)
    expect(calendarIndexRowsForDate(view, '2026-06-30').map((row) => row.id)).toHaveLength(8)
  })

  it('puts a note on the local day it was created, not its UTC day (STORE-5)', async () => {
    // 2026-06-03 21:30 Pacific is 2026-06-04 04:30 UTC.
    setTimeZoneForTests('America/Los_Angeles')
    try {
      const view = testReadModelView(await testVaultReadModelOf([noteRecordFixture({ id: 'note_evening', body: '# Evening', createdAt: '2026-06-04T04:30:00.000Z' })]))

      expect(calendarIndexRowsForDate(view, '2026-06-03')).toEqual([{ kind: 'note', id: 'note_evening', date: '2026-06-03' }])
      expect(calendarIndexRowsForDate(view, '2026-06-04')).toEqual([])
      expect(queryCalendarIndexRows(view, allCalendarIndexRowOptions, { from: '2026-06-04', to: '2026-06-30' })).toEqual([])
    } finally {
      setTimeZoneForTests(null)
    }
  })

  it('reads the six weeks the month grid shows', () => {
    expect(calendarMonthGridRange(new Date(2026, 5, 15))).toEqual({ from: '2026-05-31', to: '2026-07-11' })
  })
})
