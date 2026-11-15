import { renderHook } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReadModelView } from '../services/readModel/client/types'
import { noteRecordFixture, paperRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { calendarKindToggles } from './calendarKinds'
import { calendarEntriesFromReadModel, useCalendarMemos } from './useCalendarMemos'
import { calendarMonthGridRange, queryCalendarTruncatedKinds } from './calendarIndexRows'
import { at } from '../test/at';

type CalendarRowsAnswer = {
  rows: Array<{ kind: 'task' | 'transcript' | 'note' | 'paper'; id: string; value: string }>
  truncatedKinds: Array<'task' | 'transcript' | 'note' | 'paper'>
}

let calendarIndexView!: ReadModelView

beforeAll(async () => {
  // Done task and archived transcript: hydration keeps them only with status 'all' and archive 'withArchived'.
  calendarIndexView = testReadModelView(await testVaultReadModelOf([
    personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Calendar' }),
    personRecordFixture({ id: 'person_paper', firstName: 'Alex', lastName: 'Paper' }),
    personRecordFixture({ id: 'person_grace', firstName: 'Grace', lastName: 'Transcript' }),
    personRecordFixture({ id: 'person_note', firstName: 'Note', lastName: 'Person' }),
    projectRecordFixture({ id: 'project_calendar', name: 'Calendar Project' }),
    taskRecordFixture({ id: 'task_linked', name: 'Linked task' }),
    taskRecordFixture({
      id: 'task_done',
      name: 'Done task',
      status: 'done',
      dueDate: '2026-06-28',
      assignees: ['person_alex'],
      projectId: 'project_calendar',
    }),
    transcriptRecordFixture({
      id: 'transcript_sync',
      name: 'Sync transcript',
      date: '2026-06-28',
      participants: ['person_grace'],
      archived: true,
    }),
    noteRecordFixture({
      id: 'note_sync',
      body: 'Discuss sync',
      taskId: 'task_linked',
      people: ['person_note'],
      createdAt: '2026-06-28T10:00:00.000Z',
    }),
    paperRecordFixture({
      id: 'paper_sync',
      name: 'Paper sync',
      date: '2026-06-28',
      participants: ['person_paper'],
      projectId: 'project_calendar',
    }),
  ]))
})

/** `calendarRows` stays a hand-written stub; every other read, including `listRows`, uses the index. */
function viewWithCalendarRows(
  indexView: ReadModelView,
  calendarRows: (args: { from: string; to: string; search?: string }, scope?: unknown) => CalendarRowsAnswer | undefined,
): ReadModelView {
  const view: ReadModelView = {
    scope: indexView.scope,
    state(op, args, scope) {
      if (op !== 'calendarRows') return indexView.state(op, args, scope)
      try {
        const data = calendarRows(args as { from: string; to: string; search?: string }, scope ?? indexView.scope)
        if (data === undefined) return { data: undefined, status: 'error', error: new Error('unavailable'), isFetching: false }
        return { data, status: 'success', error: undefined, isFetching: false } as never
      } catch (error) {
        return { data: undefined, status: 'error', error: error instanceof Error ? error : new Error(String(error)), isFetching: false }
      }
    },
    read(op, args, scope) {
      const answer = view.state(op, args, scope)
      return answer.status === 'success' ? answer.data : undefined
    },
    withScope(next) {
      return viewWithCalendarRows(indexView.withScope(next), calendarRows)
    },
  }
  return view
}

describe('useCalendarMemos', () => {
  it('hydrates calendar entries from SQL read-model rows instead of full object maps', () => {
    const calendarRows = vi.fn(({ from, to }: { from: string; to: string }): CalendarRowsAnswer => ({
      rows: from === '2026-05-31' && to === '2026-07-11'
        ? [
            { kind: 'task', id: 'task_done', value: '2026-06-28' },
            { kind: 'transcript', id: 'transcript_sync', value: '2026-06-28' },
            { kind: 'note', id: 'note_sync', value: '2026-06-28T10:00:00.000Z' },
            { kind: 'paper', id: 'paper_sync', value: '2026-06-28' },
          ]
        : from === '2026-09-01' && to === '2026-09-01' ? [{ kind: 'task', id: 'task_done', value: '2026-09-01' }] : [],
      truncatedKinds: [],
    }))
    const readModelView = viewWithCalendarRows(calendarIndexView, calendarRows)

    const { result } = renderHook(() => useCalendarMemos({
      sessionVaultId: 'vault_test',
      readModelView,
      workspaceSearchCalendar: 'sync',
      calendarFilters: { kinds: calendarKindToggles(true), openTasksOnly: false },
      taskListToday: '2026-06-29',
      calendarAnchor: new Date(2026, 5, 15),
      openObjectPanel: vi.fn(),
      setSelectedObjectId: vi.fn(),
    }))

    expect(result.current.calendarEntries.map((entry) => entry.title)).toEqual([
      'Discuss sync',
      'Paper sync',
      'Done task',
      'Sync transcript',
    ])
    expect(at(result.current.calendarEntries, 0).meta).toContain('Task: Linked task')
    expect(at(result.current.calendarEntries, 1).meta).toContain('Calendar Project')
    expect(at(result.current.calendarEntries, 1).meta).toContain('Alex Paper')
    expect(at(result.current.calendarEntries, 2).meta).toContain('Calendar Project')
    expect(at(result.current.calendarEntries, 2).meta).toContain('Alex Calendar')
    expect(at(result.current.calendarEntries, 3).meta).toContain('Grace Transcript')
    // The month grid's six weeks are the range read; a day off the grid reads that day alone.
    expect(calendarRows).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-05-31', to: '2026-07-11', search: 'sync' }), expect.anything())
    const callsBeforeDay = calendarRows.mock.calls.length
    const onGrid = result.current.calendarEntriesForDate('2026-06-28')
    expect(onGrid.entries.map((entry) => entry.title)).toHaveLength(4)
    expect(onGrid.availability).toBe('ready')
    expect(calendarRows).toHaveBeenCalledTimes(callsBeforeDay)
    expect(result.current.calendarEntriesForDate('2026-09-01').entries.map((entry) => entry.id)).toEqual(['task_done'])
    expect(calendarRows).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-09-01', to: '2026-09-01' }), expect.anything())
  })

  it('reads one day again when that day is on a month grid whose kinds were cut off', () => {
    const calendarRows = vi.fn(({ from, to }: { from: string; to: string }): CalendarRowsAnswer => ({
      rows: from === '2026-06-28' && to === '2026-06-28'
        ? [{ kind: 'task', id: 'task_done', value: '2026-06-28' }]
        : [
            { kind: 'task', id: 'task_done', value: '2026-06-28' },
            { kind: 'transcript', id: 'transcript_sync', value: '2026-06-28' },
            { kind: 'note', id: 'note_sync', value: '2026-06-28T10:00:00.000Z' },
            { kind: 'paper', id: 'paper_sync', value: '2026-06-28' },
          ],
      truncatedKinds: from === '2026-06-28' ? [] : ['task'],
    }))
    const readModelView = viewWithCalendarRows(calendarIndexView, calendarRows)
    const { result } = renderHook(() => useCalendarMemos({
      sessionVaultId: 'vault_test',
      readModelView,
      workspaceSearchCalendar: 'launch',
      calendarFilters: { kinds: { ...calendarKindToggles(false), task: true, transcript: true }, openTasksOnly: true },
      taskListToday: '2026-06-29',
      calendarAnchor: new Date(2026, 5, 15),
      openObjectPanel: vi.fn(),
      setSelectedObjectId: vi.fn(),
    }))

    expect(result.current.calendarEntriesForDate('2026-06-28').entries.map((entry) => entry.id)).toEqual(['task_done'])
    expect(calendarRows).toHaveBeenCalledWith(expect.objectContaining({
      from: '2026-06-28',
      to: '2026-06-28',
      search: 'launch',
      kinds: [
        expect.objectContaining({ kind: 'task', filters: expect.objectContaining({ status: 'notDone' }) }),
        expect.objectContaining({ kind: 'transcript' }),
      ],
    }), expect.anything())
  })

  it('reads a calendar list panel instance\'s own month, search and filters through the bounded read (APP-2, READ-1)', () => {
    const calendarRows = vi.fn(({ from, to }: { from: string; to: string }): CalendarRowsAnswer => ({
      rows: from === '2026-08-30' && to === '2026-10-10' ? [{ kind: 'task', id: 'task_done', value: '2026-09-02' }] : [],
      truncatedKinds: [],
    }))
    const readModelView = viewWithCalendarRows(calendarIndexView, calendarRows)
    const filters = { kinds: { ...calendarKindToggles(false), task: true }, openTasksOnly: false }

    const result = calendarEntriesFromReadModel(readModelView, {
      search: 'done', filters, range: calendarMonthGridRange(new Date(2026, 8, 1)), taskListToday: '2026-06-29', openEntry: vi.fn(),
    })

    expect(calendarRows).toHaveBeenCalledTimes(1)
    expect(calendarRows).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-08-30', to: '2026-10-10', search: 'done' }), expect.anything())
    expect(result.filteredCalendarDates.map(([date]) => date)).toEqual(['2026-09-02'])
    expect(result.truncatedKinds).toEqual([])
  })

  it('reports the kinds whose month list was cut off', () => {
    const calendarRows = vi.fn((): CalendarRowsAnswer => ({
      rows: [{ kind: 'task', id: 'task_done', value: '2026-09-02' }],
      truncatedKinds: ['task'],
    }))
    const readModelView = viewWithCalendarRows(calendarIndexView, calendarRows)
    const result = calendarEntriesFromReadModel(readModelView, {
      search: '', filters: { kinds: { ...calendarKindToggles(false), task: true }, openTasksOnly: false },
      range: calendarMonthGridRange(new Date(2026, 8, 1)), taskListToday: '2026-06-29', openEntry: vi.fn(),
    })
    expect(result.truncatedKinds).toEqual(['task'])
    expect(queryCalendarTruncatedKinds(readModelView, {
      query: '', kinds: { ...calendarKindToggles(false), task: true }, openTasksOnly: false,
    }, calendarMonthGridRange(new Date(2026, 8, 1)))).toEqual(['task'])
  })
})
