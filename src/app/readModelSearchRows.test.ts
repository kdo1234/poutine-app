// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView } from '../test/readModelTestClient'
import { queryReadModelListRowsWithSearchRows, queryReadModelListRowsWithSearchRowsAndRecords, readModelListRowsWithSearchRows, readModelListRowsWithSearchRowsAndRecords, searchRowFromReadModelListRow, searchRowsFromReadModelListRows } from './readModelSearchRows'
import type { TaskListRow } from '../services/readModel'

describe('read-model search row mappers', () => {
  it('maps read-model list rows through the shared batch helper', () => {
    const rows = [
      {
        id: 'task_1',
        name: 'Review plan',
        createdAt: '2026-06-28T10:00:00.000Z',
        updatedAt: '2026-06-28T10:05:00.000Z',
        path: '/vault/task/task_1.toml',
      },
      {
        id: 'task_2',
        name: 'Write tests',
        createdAt: '2026-06-28T11:00:00.000Z',
        updatedAt: '2026-06-28T11:05:00.000Z',
        path: '/vault/task/task_2.toml',
      },
    ] as TaskListRow[]

    expect(searchRowsFromReadModelListRows('task', rows)).toEqual(rows.map((row) => searchRowFromReadModelListRow('task', row)))
  })

  it('keeps list rows and search rows bundled from one read-model result', () => {
    const rows = [
      {
        id: 'task_1',
        name: 'Review plan',
        createdAt: '2026-06-28T10:00:00.000Z',
        updatedAt: '2026-06-28T10:05:00.000Z',
        path: '/vault/task/task_1.toml',
      },
    ] as TaskListRow[]

    expect(readModelListRowsWithSearchRows('task', { rows })).toEqual({
      listRows: rows,
      searchRows: searchRowsFromReadModelListRows('task', rows),
    })
    expect(readModelListRowsWithSearchRows('task', null)).toEqual({
      listRows: [],
      searchRows: [],
    })
  })

  it('keeps records bundled with list and search rows when a mapper is provided', () => {
    const rows = [
      {
        id: 'task_1',
        name: 'Review plan',
        createdAt: '2026-06-28T10:00:00.000Z',
        updatedAt: '2026-06-28T10:05:00.000Z',
        path: '/vault/task/task_1.toml',
      },
    ] as TaskListRow[]

    expect(readModelListRowsWithSearchRowsAndRecords('task', { rows }, (row) => ({
      id: row.id,
      title: row.name,
    }))).toEqual({
      listRows: rows,
      searchRows: searchRowsFromReadModelListRows('task', rows),
      records: [{ id: 'task_1', title: 'Review plan' }],
    })
  })

  it('queries and bundles list and search rows through one helper', () => {
    const rows = [
      {
        id: 'task_1',
        name: 'Review plan',
        createdAt: '2026-06-28T10:00:00.000Z',
        updatedAt: '2026-06-28T10:05:00.000Z',
        path: '/vault/task/task_1.toml',
      },
    ] as TaskListRow[]
    const source = fakeReadModelView({})
    const input = { limit: 10 }
    const queryRows = (readModel: object | null | undefined, queryInput: typeof input) => {
      expect(readModel).toBe(source)
      expect(queryInput).toBe(input)
      return { rows }
    }

    expect(queryReadModelListRowsWithSearchRows('task', queryRows, source, input)).toEqual({
      result: { rows },
      listRows: rows,
      searchRows: searchRowsFromReadModelListRows('task', rows),
    })
  })

  it('queries and bundles records through one helper', () => {
    const rows = [
      {
        id: 'task_1',
        name: 'Review plan',
        createdAt: '2026-06-28T10:00:00.000Z',
        updatedAt: '2026-06-28T10:05:00.000Z',
        path: '/vault/task/task_1.toml',
      },
    ] as TaskListRow[]

    expect(queryReadModelListRowsWithSearchRowsAndRecords('task', () => ({ rows }), fakeReadModelView({}), {}, (row) => ({
      id: row.id,
      title: row.name,
    }))).toEqual({
      result: { rows },
      listRows: rows,
      searchRows: searchRowsFromReadModelListRows('task', rows),
      records: [{ id: 'task_1', title: 'Review plan' }],
    })
  })
})

describe('read-model search row titles (KIND-2: one schema/config title owner)', () => {
  const row = (fields: Record<string, unknown>) => ({
    id: String(fields.id),
    createdAt: '2026-06-28T10:00:00.000Z',
    updatedAt: '2026-06-28T10:05:00.000Z',
    path: 'x.toml',
    fields,
    ...fields,
  })

  it('titles every kind by its schema display field, not a `name` default', () => {
    expect(searchRowFromReadModelListRow('report', row({ id: 'report_1', title: 'Weekly status' }) as never).title).toBe('Weekly status')
    expect(searchRowFromReadModelListRow('card', row({ id: 'card_1', front: 'Capital of France?\nhint' }) as never).title).toBe('Capital of France?')
    expect(searchRowFromReadModelListRow('study', row({ id: 'study_1', slug: 'graphs' }) as never).title).toBe('graphs')
    expect(searchRowFromReadModelListRow('learnday', row({ id: 'learnday_1', date: '2026-06-28' }) as never).title).toBe('2026-06-28')
    expect(searchRowFromReadModelListRow('learnpack', row({ id: 'learnpack_1', packId: 'python-basics' }) as never).title).toBe('python-basics')
  })

  it('keeps the existing titles and fallbacks of the core kinds', () => {
    expect(searchRowFromReadModelListRow('note', row({ id: 'note_1', body: '# Plan\nbody' }) as never).title).toBe('Plan')
    expect(searchRowFromReadModelListRow('note', row({ id: 'note_2', body: '' }) as never).title).toBe('New Note')
    expect(searchRowFromReadModelListRow('person', row({ id: 'person_1', firstName: 'Alex', lastName: 'Example' }) as never).title).toBe('Alex Example')
    expect(searchRowFromReadModelListRow('source', row({ id: 'source_1', name: '', originalFileName: 'a.pdf' }) as never).title).toBe('a.pdf')
    expect(searchRowFromReadModelListRow('transcript', row({ id: 'transcript_1', name: '', date: '2026-06-28' }) as never)).toMatchObject({ title: 'Untitled', meta: '2026-06-28' })
    expect(searchRowFromReadModelListRow('task', row({ id: 'task_1', name: 'Ship' }) as never)).toMatchObject({ title: 'Ship', meta: 'task/task_1.toml' })
  })
})

describe('read-model search row meta (never an absolute filesystem path)', () => {
  // The meta is built from the id: a row whose `path` names a filesystem folder never shows it.
  const root = '/private/var/folders/xy/T/poutine-e2e-AbC123/vault'
  const row = (fields: Record<string, unknown>, relativePath: string) => ({
    id: String(fields.id),
    createdAt: '2026-06-28T10:00:00.000Z',
    updatedAt: '2026-06-28T10:05:00.000Z',
    path: `${root}/${relativePath}`,
    fields,
    ...fields,
  })

  it('a kind with no configured meta shows its vault-relative path', () => {
    const report = searchRowFromReadModelListRow('report', row({ id: 'report_22cft97z', title: '' }, 'report/report_22cft97z.md') as never)
    expect(report.meta).toBe('report/report_22cft97z.md')
    expect(report.path).toBe(`${root}/report/report_22cft97z.md`)
    expect(searchRowFromReadModelListRow('task', row({ id: 'task_1', name: 'Plan' }, 'task/task_1.toml') as never).meta).toBe('task/task_1.toml')
  })

  it('a configured meta field wins, and its path fallback is vault-relative too', () => {
    expect(searchRowFromReadModelListRow('transcript', row({ id: 'transcript_1', date: '2026-06-27' }, 'transcript/transcript_1.toml') as never).meta).toBe('2026-06-27')
    expect(searchRowFromReadModelListRow('transcript', row({ id: 'transcript_2', date: '' }, 'transcript/transcript_2.toml') as never).meta).toBe('transcript/transcript_2.toml')
  })
})
