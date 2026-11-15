import { describe, expect, it } from 'vitest'
import { missingObjectLabel } from './liveObjectLabel'
import { formatLocalDate } from './dateDisplay'
import { POUTINE_VIEW_EMPTY_GROUP_LABEL } from './poutineViewRollups'
import { viewCellLinks, viewCheckGlyph, viewColumnLabel, viewCountText, viewEmptyText, viewGroupHeaders, viewGroupLabel, viewKindTitle, viewSumText, viewValueText } from './viewCellLink'

describe('view cell links', () => {
  it('links the name cell to the row and leaves plain columns as text', () => {
    const row = { id: 'task_1', name: 'Ship report', status: 'open', dueDate: '2026-07-10' }
    expect(viewCellLinks('task', 'name', row)).toEqual([
      { text: 'Ship report', missing: false, target: { kind: 'task', id: 'task_1' } },
    ])
    expect(viewCellLinks('task', 'status', row)).toEqual([{ text: 'open', missing: false }])
    expect(viewCellLinks('task', 'dueDate', row)).toEqual([{ text: formatLocalDate('2026-07-10'), missing: false }])
  })

  it('labels a reference from its preview, and Missing when that object is gone', () => {
    const row = {
      id: 'task_1',
      name: 'Ship report',
      projectId: 'project_nseedacme',
      project: { id: 'project_nseedacme', name: 'project_nseedacme', exists: false },
    }
    expect(viewCellLinks('task', 'projectId', row)).toEqual([
      { text: missingObjectLabel, missing: true, target: { kind: 'project', id: 'project_nseedacme' } },
    ])
    const live = {
      ...row,
      projectId: 'project_acme',
      project: { id: 'project_acme', name: 'Acme', exists: true },
    }
    expect(viewCellLinks('task', 'projectId', live)[0]).toMatchObject({ text: 'Acme', missing: false, target: { kind: 'project', id: 'project_acme' } })
  })
})

describe('the view field formatter (A5)', () => {
  it('heads a column with its schema label, else its key in words', () => {
    expect([viewColumnLabel('task', 'name'), viewColumnLabel('task', 'dueDate'), viewColumnLabel('task', 'openSubtaskCount')]).toEqual(['Name', 'Due date', 'Open subtask count'])
    expect(viewGroupHeaders('task', 'status', undefined)).toEqual(['Status', 'Count'])
    expect(viewGroupHeaders('task', undefined, 'openSubtaskCount')).toEqual(['Tasks', 'Sum of Open subtask count'])
    expect(viewSumText('task', 'openSubtaskCount', 5, 1)).toBe('Sum of Open subtask count: 5 (1 non-numeric skipped)')
  })

  it.each([
    ['a date', 'dueDate', '2026-07-10', formatLocalDate('2026-07-10')],
    ['a timestamp', 'updatedAt', '2026-05-31T10:00:00.000Z', formatLocalDate('2026-05-31T10:00:00.000Z', 'dateTime')],
    ['a true flag', 'pinned', 'true', viewCheckGlyph],
    ['a false flag', 'pinned', 'false', ''],
    ['a name that looks like a date', 'name', '2026-07-10', '2026-07-10'],
    ['plain text', 'status', 'open', 'open'],
  ])('shows %s through the app formatters', (_name, column, text, expected) => {
    expect(viewValueText('task', column, text)).toBe(expected)
  })

  it('labels group rows and names the kind in the footer and the empty state', () => {
    const titles = new Map([['project_acme', 'Acme']])
    expect(viewGroupLabel('task', 'projectId', 'project_acme', titles)).toBe('Acme')
    expect(viewGroupLabel('task', 'projectId', 'project_gone', titles)).toBe(missingObjectLabel)
    expect(viewGroupLabel('task', 'projectId', POUTINE_VIEW_EMPTY_GROUP_LABEL, titles)).toBe(POUTINE_VIEW_EMPTY_GROUP_LABEL)
    expect(viewGroupLabel('task', 'pinned', 'true')).toBe(viewCheckGlyph)
    expect([viewCountText('task', 12, 260), viewCountText('task', 1, 1), viewEmptyText('note'), viewKindTitle('task')]).toEqual(['12 of 260 tasks', '1 of 1 task', 'No matching notes', 'Tasks'])
  })
})
