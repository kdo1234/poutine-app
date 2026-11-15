// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelGlobalSearchOptions } from '../services/readModel'
import { readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { readModelListQueryKinds } from '../services/readModel'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { readModelListAvailabilityLabel } from './readModelListRows'
import { naturalLanguagePersonResolver, queryMergedReadModelGlobalSearchRows, queryReadModelGlobalSearchRows, readModelGlobalSearchKindsFromFilters } from './readModelGlobalSearchRows'
import type { ReadModelView } from '../services/readModel/client/types'
import type { VaultScope } from '../services/readModel/vaultScope'
import type { FakeReadModelHandlers } from '../test/readModelTestClient'

describe('queryReadModelGlobalSearchRows', () => {
  it('derives supported read-model global search kinds from filter state', () => {
    expect(readModelGlobalSearchKindsFromFilters(undefined)).toEqual([...readModelListQueryKinds])
    expect(readModelGlobalSearchKindsFromFilters(undefined)).toEqual(expect.arrayContaining(['task', 'note', 'project', 'person', 'transcript', 'source', 'paper', 'chat']))
    expect(readModelGlobalSearchKindsFromFilters([])).toEqual([...readModelListQueryKinds])
    expect(readModelGlobalSearchKindsFromFilters(['task', 'calendar', 'note'])).toEqual(['task', 'note'])
  })

  it('resolves natural-language people over the whole vault through bounded name lookups, not a capped person list', async () => {
    const index = await createSqliteIndex()
    const crowd = Array.from({ length: 260 }, (_, position) => personRecordFixture({
      id: `person_crowd${String(position).padStart(3, '0')}`,
      firstName: `Aaron${String(position).padStart(3, '0')}`,
      lastName: 'Crowd',
      updatedAt: '2026-06-28T12:00:00.000Z',
    }))
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        ...crowd,
        personRecordFixture({ id: 'person_zara', firstName: 'Zara', lastName: 'Tan', updatedAt: '2020-01-01T00:00:00.000Z' }),
        personRecordFixture({ id: 'person_gone', firstName: 'Gone', lastName: 'Away', archived: true }),
        taskRecordFixture({ id: 'task_for_zara', name: 'Ship it', assignees: ['person_zara'] }),
        taskRecordFixture({ id: 'task_other', name: 'Ship that', assignees: ['person_crowd001'] }),
      ],
    })

    const readModel = testReadModelView(index)
    const resolve = naturalLanguagePersonResolver(readModel)
    expect(resolve('Zara')).toBe('person_zara')
    expect(resolve('zara tan')).toBe('person_zara')
    // Exact people only: a prefix or a typo stays search text.
    expect(resolve('Zar')).toBe('')
    expect(resolve('Zaro')).toBe('')
    // Several matches are no match (never a silent first one).
    expect(resolve('Crowd')).toBe('')

    const result = queryReadModelGlobalSearchRows({
      readModel,
      query: 'tasks assigned to Zara',
      kinds: ['task'],
      archive: 'active',
      today: '2026-06-28',
    })
    expect(result.recognizedNaturalSearch).toBe(true)
    expect(result.rows.map((row) => row.id)).toEqual(['task_for_zara'])
  })

  it('resolves nobody when the read model is unavailable (fails closed)', () => {
    expect(naturalLanguagePersonResolver(null)('Zara')).toBe('')
    expect(naturalLanguagePersonResolver(fakeReadModelView({ personNameMatches: () => { throw new Error('closed') } }))('Zara')).toBe('')
  })

  it('passes explicit pagination to SQL global search', () => {
    const queryGlobalSearchRows = vi.fn((_query: string, _options?: ReadModelGlobalSearchOptions): WorkspaceIndexSearchRow[] => [])
    const readModel = fakeReadModelView({ globalSearchRows: ({ query, options }) => queryGlobalSearchRows(query, options) })

    queryReadModelGlobalSearchRows({
      readModel,
      query: 'launch',
      kinds: ['task', 'note'],
      archive: 'active',
      sort: 'updated',
      direction: 'desc',
      today: '2026-06-28',
      limit: 25,
      offset: 50,
    })

    expect(queryGlobalSearchRows).toHaveBeenCalledWith('launch', {
      kinds: ['task', 'note'],
      archive: 'active',
      sort: 'updated',
      direction: 'desc',
      limit: 25,
      offset: 50,
    })
  })

  it('passes explicit pagination through recognized task natural-language search', () => {
    const queryListRows = readModelQueryListRowsSpy()
    const riley = { id: 'person_riley', firstName: 'Riley', lastName: 'Tan', emails: [], favorite: false, archived: false, createdAt: '', updatedAt: '' }
    const readModel = readModelQuerySource(queryListRows, {
      personNameMatches: ({ query }) => ({ name: [], firstName: query === 'Riley' ? [riley] : [], prefix: [], fuzzy: [] }),
    })

    const result = queryReadModelGlobalSearchRows({
      readModel,
      query: 'tasks assigned to Riley due tomorrow',
      kinds: ['task'],
      archive: 'active',
      today: '2026-06-28',
      limit: 10,
      offset: 20,
    })

    expect(result.recognizedNaturalSearch).toBe(true)
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      filters: expect.objectContaining({
        assigneeId: 'person_riley',
        dueDate: '2026-06-29',
      }),
      page: { limit: 10, offset: 20 },
    }))
  })

  it('does not treat a missing or failed read as no matches (READ-5)', () => {
    const input = { query: 'launch', kinds: ['task' as const], archive: 'active' as const, today: '2026-06-28' }
    const missing = queryReadModelGlobalSearchRows({ ...input, readModel: null })
    expect(missing.rows).toEqual([])
    expect(readModelListAvailabilityLabel(missing)).toBe(readModelUnavailableMessage)

    const loading = queryReadModelGlobalSearchRows({ ...input, readModel: fakeReadModelView({}) })
    expect(loading).toMatchObject({ rows: [], loading: true })
    expect(readModelListAvailabilityLabel(loading)).toBe('Loading…')

    const down = queryReadModelGlobalSearchRows({ ...input, readModel: fakeReadModelView({ globalSearchRows: () => { throw new Error('closed') } }) })
    expect(down.rows).toEqual([])
    expect(readModelListAvailabilityLabel(down)).toBe(readModelUnavailableMessage)

    const empty = queryReadModelGlobalSearchRows({ ...input, readModel: fakeReadModelView({ globalSearchRows: () => [] }) })
    expect(empty).toMatchObject({ rows: [], recognizedNaturalSearch: false })
    expect(empty.loading).toBeUndefined()
    expect(empty.error).toBeUndefined()

    const untouched = vi.fn(() => [])
    expect(queryReadModelGlobalSearchRows({ ...input, kinds: [], readModel: fakeReadModelView({ globalSearchRows: untouched }) })).toEqual({ rows: [], handledKinds: [], recognizedNaturalSearch: false })
    expect(untouched).not.toHaveBeenCalled()
    expect(queryReadModelGlobalSearchRows({ ...input, kinds: [], readModel: null })).toEqual({ rows: [], handledKinds: [], recognizedNaturalSearch: false })
  })

  it('keeps a recognized natural search loading or unavailable until the list answers (READ-5)', () => {
    const base = { query: 'tasks due tomorrow', kinds: ['task' as const], archive: 'active' as const, today: '2026-06-28' }
    const loading = queryReadModelGlobalSearchRows({ ...base, readModel: fakeReadModelView({}) })
    expect(loading.recognizedNaturalSearch).toBe(true)
    expect(loading.rows).toEqual([])
    expect(loading.loading).toBe(true)

    const down = queryReadModelGlobalSearchRows({
      ...base,
      readModel: fakeReadModelView({ listRows: () => { throw new Error('closed') } }),
    })
    expect(down.recognizedNaturalSearch).toBe(true)
    expect(down.rows).toEqual([])
    expect(readModelListAvailabilityLabel(down)).toBe(readModelUnavailableMessage)
  })
})

describe('queryMergedReadModelGlobalSearchRows', () => {
  function sessionView(byVault: Record<string, FakeReadModelHandlers>): ReadModelView {
    const make = (scope: VaultScope): ReadModelView => {
      const id = typeof scope === 'string' ? scope : ''
      const inner = fakeReadModelView(byVault[id] ?? {}, typeof scope === 'string' ? scope : 'session')
      return {
        scope,
        read: (op, args, readScope) => inner.read(op, args, readScope),
        state: (op, args, readScope) => inner.state(op, args, readScope),
        withScope: (next) => make(next),
      }
    }
    return make(['vault_a', 'vault_b'])
  }

  it('stays loading while one vault is still resolving "tasks for Riley"', () => {
    const riley = { id: 'person_riley', firstName: 'Riley', lastName: 'Tan', emails: [], favorite: false, archived: false, createdAt: '', updatedAt: '' }
    const task = { id: 'task_for_riley', title: 'Ship it', updatedAt: '2026-06-28T12:00:00.000Z', createdAt: '2026-06-28T12:00:00.000Z', archived: false }
    const view = sessionView({
      vault_a: {
        personNameMatches: () => ({ name: [], firstName: [riley], prefix: [], fuzzy: [] }),
        listRows: ((args: { input: { page: { limit: number; offset: number } } }) => ({ rows: [task], totalCount: 1, page: args.input.page })) as unknown as FakeReadModelHandlers['listRows'],
      },
      // vault_b has no personNameMatches answer yet.
    })

    const result = queryMergedReadModelGlobalSearchRows(view, [{ vaultId: 'vault_a' }, { vaultId: 'vault_b' }], {
      query: 'tasks for Riley',
      kinds: ['task'],
      archive: 'active',
      today: '2026-06-28',
    })

    expect(result.loading).toBe(true)
    expect(result.rows).toEqual([])
    expect(result.recognizedNaturalSearch).toBe(true)
    expect(result.error).toBeUndefined()
  })
})
