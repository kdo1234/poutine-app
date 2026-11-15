// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { READ_MODEL_MAIN_LIST_LIMIT, mergeRecordsById, countReadModelListRows, hasReadModelRows, mainObjectListQueryInput, objectRecordBaseFromReadModelRow, objectRecordFromConfiguredReadModelRow, objectRecordFromReadModelRow, queryReadModelListRows, queryReadModelRows, readModelListAvailability, readModelListAvailabilityLabel, readModelListFilterOptions, readModelRowOmittedFields, readModelSnapshotAvailability, readModelListPage, readModelReferenceOptionsForKinds, readModelSqlTableNames, relatedRecordIdsFromReadModelRows } from './readModelListRows'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { objectSchemas } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { partialRowRecordFields } from '../services/readModel/partialRowRecords'
import { kindMapFixture } from '../test/kindMapFixture'
import { personRecordFixture, projectRecordFixture } from '../test/recordFixtures'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { readModelUnavailableCopy, readModelUnavailableMessage } from '../services/readModel/readFailures'
import { ReadModelUnavailableError } from '../services/readModel/client/types'

describe('hasReadModelRows', () => {
  it('derives list query pages from limit and optional offset', () => {
    expect(readModelListPage({ limit: 25 })).toEqual({ limit: 25, offset: 0 })
    expect(readModelListPage({ limit: 25, offset: 50 })).toEqual({ limit: 25, offset: 50 })
  })

  it('routes page-less app list queries through the generic SQL list-row API', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => readModelListResult(input, [{ id: 'note_1' } as never]))
    const readModel = readModelQuerySource(queryListRows)

    const result = queryReadModelListRows(readModel, {
      kind: 'note',
      search: 'alpha',
      filters: { archive: 'active' },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      limit: 25,
      offset: 50,
    })

    expect(result.page).toEqual({ limit: 25, offset: 50 })
    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'note',
      search: 'alpha',
      filters: { archive: 'active' },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('counts read-model rows through the generic SQL list-row API', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => readModelListResult(input, [], { totalCount: 7 }))
    const readModel = readModelQuerySource(queryListRows)

    expect(countReadModelListRows(readModel, {
      kind: 'transcript',
      search: '',
      filters: { projectId: 'project_1', archive: 'withArchived' },
    })).toBe(7)
    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'transcript',
      search: '',
      filters: { projectId: 'project_1', archive: 'withArchived' },
      page: { limit: 1, offset: 0 },
    })
  })

  it('returns the shared empty-with-error result when the SQL read model is unavailable', () => {
    expect(queryReadModelRows(null, {
      kind: 'task',
      page: { limit: 10, offset: 5 },
    })).toEqual({
      rows: [],
      totalCount: 0,
      page: { limit: 10, offset: 5 },
      diagnostics: {
        queryName: 'task.list',
        durationMs: 0,
        rowCount: 0,
      },
      error: readModelUnavailableMessage,
    })
  })

  it('reads configured list filter options through the generic SQL filter-options API', () => {
    const queryListFilterOptions = vi.fn((_args: { kind: string }) => ({
      options: {
        projectIds: ['project_alpha'],
        assigneeIds: ['person_riley'],
      },
    }))

    expect(readModelListFilterOptions(fakeReadModelView({ listFilterOptions: (args) => queryListFilterOptions(args) as never }), 'task', {
      projectIds: [],
      assigneeIds: [],
    })).toEqual({
      projectIds: ['project_alpha'],
      assigneeIds: ['person_riley'],
      error: '',
    })
    expect(queryListFilterOptions).toHaveBeenCalledExactlyOnceWith({ kind: 'task' })
    expect(readModelListFilterOptions(null, 'task', {
      projectIds: [],
      assigneeIds: [],
    })).toEqual({
      projectIds: [],
      assigneeIds: [],
      error: readModelUnavailableMessage,
    })
  })

  it('returns false when the SQL read model is unavailable', () => {
    expect(hasReadModelRows(null, 'note')).toBe(false)
    expect(hasReadModelRows(fakeReadModelView({}), 'note')).toBe(false)
  })

  it('checks existence through the generic SQL list-row API', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => readModelListResult(input, [{ id: 'person_1' } as never]))
    const readModel = readModelQuerySource(queryListRows)

    expect(hasReadModelRows(readModel, 'person', { today: '2026-06-28' })).toBe(true)
    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'person',
      filters: { archive: 'withArchived', today: '2026-06-28' },
      page: { limit: 1, offset: 0 },
    })
  })

  it('projects shared object record base fields from read-model rows', () => {
    expect(objectRecordBaseFromReadModelRow({
      id: 'task_1',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      pinned: true,
      archived: false,
    })).toEqual({
      id: 'task_1',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      pinned: true,
      archived: false,
    })
  })

  it('projects related object ids without display-only fields', () => {
    expect(relatedRecordIdsFromReadModelRows([
      { id: 'person_1', name: 'Person One', exists: true },
      { id: 'person_2', name: 'Person Two', exists: false },
    ])).toEqual(['person_1', 'person_2'])
  })

  it('hydrates object records from read-model rows through configured scalar and relationship fields', () => {
    expect(objectRecordFromReadModelRow<{
      id: string
      createdAt: string
      updatedAt: string
      pinned?: boolean
      archived?: boolean
      name: string
      dueDate?: string
      assignees: string[]
      rows: unknown[]
      system?: boolean
    }>({
      id: 'task_1',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      pinned: true,
      archived: false,
      name: 'Task One',
      dueDate: '',
      assignees: [{ id: 'person_1', name: 'Person One', exists: true }],
      fields: { system: true },
    } as Parameters<typeof objectRecordFromReadModelRow>[0], {
      scalarFields: ['name', 'dueDate'],
      relatedFields: ['assignees'],
      emptyStringToUndefinedFields: ['dueDate'],
      defaults: { rows: [] },
      overrides: (row) => ({ system: Boolean(row.fields?.system) }),
    })).toEqual({
      id: 'task_1',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      pinned: true,
      archived: false,
      name: 'Task One',
      assignees: ['person_1'],
      rows: [],
      system: true,
    })
  })

  it('reads reference options for configured read-model kinds through SQLite ids', async () => {
    const asked: string[] = []
    const readModel = fakeReadModelView({
      objectIdsForKind: ({ kind }) => {
        asked.push(kind)
        if (kind === 'project') return ['project_a', 'project_b']
        if (kind === 'person') return ['person_a']
        return []
      },
    })

    expect(readModelReferenceOptionsForKinds(readModel, ['project', 'person'])).toEqual({
      options: { project: ['project_a', 'project_b'], person: ['person_a'] },
      error: '',
    })
    expect(asked).toEqual(['project', 'person'])
    expect(readModelReferenceOptionsForKinds(null, ['project'])).toEqual({
      options: { project: [] },
      error: readModelUnavailableMessage,
    })
    // A throwing per-kind read is unavailable, never an empty list (READ-2).
    const throwing = readModelReferenceOptionsForKinds(fakeReadModelView({
      objectIdsForKind: () => { throw new Error('broken index') },
    }), ['project'])
    expect(throwing.options).toEqual({ project: [] })
    expect(throwing.error).toBe(readModelUnavailableCopy.failed)

    // The same ids from a real index (TEST-1).
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        projectRecordFixture({ id: 'project_a', name: 'A' }),
        projectRecordFixture({ id: 'project_b', name: 'B' }),
        personRecordFixture({ id: 'person_a', firstName: 'Ana' }),
      ],
    })
    const { options } = readModelReferenceOptionsForKinds(testReadModelView(index), ['project', 'person'])
    expect([...options.project].sort()).toEqual(['project_a', 'project_b'])
    expect(options.person).toEqual(['person_a'])
  })

  it('reads SQL table names through the shared metadata helper', async () => {
    expect(readModelSqlTableNames(fakeReadModelView({
      indexTableNames: () => ['notes', 'tasks'],
    }))).toEqual(['notes', 'tasks'])
    expect(readModelSqlTableNames(fakeReadModelView({
      indexTableNames: () => {
        throw new Error('stale')
      },
    }))).toEqual([])
    expect(readModelSqlTableNames(null)).toEqual([])
    // A real index lists its tables (sqlite_* internals excluded).
    const names = readModelSqlTableNames(testReadModelView(await createSqliteIndex()))
    expect(names).toEqual(expect.arrayContaining(['project', 'project_members', 'person']))
    expect(names.some((name) => name.startsWith('sqlite_'))).toBe(false)
  })

  it('builds main object-list query input with configured search, filters, today, and limit', () => {
    expect(mainObjectListQueryInput('note', {
      searchValuesByKind: kindMapFixture<Record<ObjectKind, string>>(() => '', { note: 'design' }),
      filters: { archive: 'active', projectId: 'project_1' },
      today: '2026-06-27',
    })).toEqual({
      search: 'design',
      filters: { archive: 'active', projectId: 'project_1' },
      today: '2026-06-27',
      limit: READ_MODEL_MAIN_LIST_LIMIT,
    })
  })
})

describe('mergeRecordsById', () => {
  it('keeps indexed order, lets a live record win for its id and appends live-only records', () => {
    const merged = mergeRecordsById(
      [{ id: 'a', v: 'indexed' }, { id: 'b', v: 'indexed' }],
      [{ id: 'b', v: 'live' }, { id: 'c', v: 'live' }],
    )
    expect(merged).toEqual([{ id: 'a', v: 'indexed' }, { id: 'b', v: 'live' }, { id: 'c', v: 'live' }])
  })
})

describe('a list that cannot answer says why (SE8)', () => {
  const input = { kind: 'task', page: { limit: 10, offset: 0 } } as const
  const throwing = (error: Error) => fakeReadModelView({ listRows: () => { throw error } })

  it.each([
    ['an index still being built', throwing(new ReadModelUnavailableError(['v'], 'not built')), 'rebuilding', readModelUnavailableCopy.rebuilding],
    ['a query that failed', throwing(new Error('boom')), 'failed', readModelUnavailableCopy.failed],
    ['no read model', null, 'failed', readModelUnavailableCopy.failed],
  ] as const)('%s reads %s: its rows carry that copy, never the failed copy with Retry for a build in progress', (_name, view, availability, copy) => {
    expect(queryReadModelRows(view, input).error).toBe(copy)
    expect(readModelListAvailability(view, 'task')).toBe(availability)
    expect(readModelListAvailabilityLabel(availability)).toBe(copy)
    expect(readModelListAvailabilityLabel({ error: copy })).toBe(copy)
  })

  it('types a render-time snapshot the same way', () => {
    expect(readModelSnapshotAvailability({ status: 'error', error: new ReadModelUnavailableError(['v'], 'not built') })).toBe('rebuilding')
    expect(readModelSnapshotAvailability({ status: 'error', error: new Error('boom') })).toBe('failed')
    expect(readModelSnapshotAvailability(undefined)).toBe('failed')
  })
})

describe('row-built records', () => {
  it('marks a row-built record of a kind whose rows leave fields out, and only those kinds', () => {
    const cardRow = {
      id: 'card_row00001',
      createdAt: '2026-07-01T09:00:00.000Z',
      updatedAt: '2026-07-01T09:00:00.000Z',
      pinned: false,
      archived: false,
      front: 'Q?',
      back: 'A',
      dueDate: '2026-07-07',
    }
    expect(readModelRowOmittedFields('card')).toEqual(['reviewLog'])
    expect(partialRowRecordFields(objectRecordFromConfiguredReadModelRow('card', cardRow as never))).toEqual(['reviewLog'])
    for (const kind of Object.keys(objectSchemas) as ObjectKind[]) {
      const record = objectRecordFromConfiguredReadModelRow(kind, { id: `${kind}_x`, createdAt: '', updatedAt: '', pinned: false, archived: false } as never)
      expect(partialRowRecordFields(record) ?? [], kind).toEqual(readModelRowOmittedFields(kind))
    }
  })
})
