import { recordWithDefaults } from '../domain/newRecord'
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { defaultSourceListFilters, defaultObjectListFiltersByKind, defaultPaperListFilters, defaultPeopleListFilters, defaultTranscriptListFilters, type ObjectListFiltersByKind } from '../domain/objectListConfig'
import type { ReadModelListRow } from '../services/readModel'
import type { ReadModelGlobalSearchOptions } from '../services/readModel'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { PersonNameMatches } from '../services/readModel/personIndex'
import { readModelListResult, readModelQueryListRowsSpy, type ReadModelListRowsHandler } from '../test/readModelTestUtils'
import { fakeReadModelView } from '../test/readModelTestClient'
import type { ReadModelView } from '../services/readModel/client/types'
import { READ_MODEL_GLOBAL_SEARCH_LIMIT } from './readModelGlobalSearchRows'
import { useDerivedFilteredLists, type DerivedFilteredListsDeps } from './useDerivedFilteredLists'

describe('useDerivedFilteredLists', () => {
  it('routes migrated task, note, project, person, transcript, document, paper, and chat global search through the read model', () => {
    const queryGlobalSearchRows = vi.fn((_query: string, _options?: ReadModelGlobalSearchOptions): WorkspaceIndexSearchRow[] => [{
      kind: 'task',
      id: 'task_1',
      title: 'Task result',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:00:00.000Z',
      path: 'task/task_1.toml',
      meta: 'task/task_1.toml',
    }])
    const readModelView = readModelViewFixture({ queryGlobalSearchRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      globalSearchQuery: 'launch',
      globalSearchFilters: {
        kinds: ['task', 'note', 'project', 'person', 'transcript', 'source', 'paper', 'chat'],
        sort: 'updated',
        direction: 'desc',
        archive: 'active',
      },
    })))

    expect(queryGlobalSearchRows).toHaveBeenCalledWith('launch', expect.objectContaining({
      kinds: ['task', 'note', 'project', 'person', 'transcript', 'source', 'paper', 'chat'],
      archive: 'active',
      limit: READ_MODEL_GLOBAL_SEARCH_LIMIT,
    }))
    expect(result.current.globalSearchRows.map((row) => `${row.kind}:${row.id}`)).toEqual(['task:task_1'])
    expect(result.current.globalSearchAvailability).toBe('ready')
  })

  it('reports global search as loading instead of an empty result before the read answers (READ-5)', () => {
    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView: fakeReadModelView({
        listRows: ({ input }) => readModelQueryListRowsSpy()(input) as never,
        listFilterOptions: () => ({ options: { projectIds: [], assigneeIds: [] } }),
        objectIdsForKind: () => [],
        indexTableNames: () => [],
      }),
      globalSearchQuery: 'launch',
      globalSearchFilters: { kinds: ['task'], archive: 'active' },
    })))
    expect(result.current.globalSearchRows).toEqual([])
    expect(result.current.globalSearchAvailability).toBe('loading')
  })

  it('loads chat list rows from the read model instead of legacy chat search', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'chat'
        ? [{
            id: 'chat_sql',
            title: 'SQL Chat',
            name: 'SQL Chat',
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'chat/chat_260627_100000_0a0a.json',
            pinned: false,
            archived: false,
            messageText: 'SQL chat preview',
            messageCount: 2,
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      workspaceSearch: workspaceSearchFixture({ chats: 'sql' }),
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'chat',
      search: 'sql',
      filters: { archive: 'active' },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
    }))
    expect(result.current.filteredChatRows).toHaveLength(1)
  })

  it('loads people list rows from the read model instead of full person objects', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'person'
        ? [{
            kind: 'person',
            id: 'person_sql',
            title: 'SQL Person',
            firstName: 'SQL',
            lastName: 'Person',
            favorite: false,
            name: 'SQL Person',
            activityCount: 2,
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'person/person_sql.toml',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      workspaceSearch: workspaceSearchFixture({ people: 'sql' }),
      objectListFiltersByKind: testObjectListFiltersByKind({
        person: {
          ...defaultPeopleListFilters,
          hasOpenTasks: 'yes',
          sort: 'activity',
          direction: 'desc',
        },
      }),
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'person',
      search: 'sql',
      filters: expect.objectContaining({
        archive: 'active',
        hasOpenTasks: 'yes',
        today: '2026-06-27',
      }),
      sort: [{ field: 'activity', direction: 'desc' }],
    }))
    expect(result.current.rows.person.map((person) => person.id)).toEqual(['person_sql'])
  })

  it('loads transcript list rows from the read model instead of full transcript objects', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'transcript'
        ? [{
            kind: 'transcript',
            id: 'transcript_sql',
            title: 'SQL Transcript',
            name: 'SQL Transcript',
            date: '2026-06-27',
            participants: [],
            projectId: 'project_sql',
            taskId: undefined,
            transcript: 'SQL transcript text',
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'transcript/transcript_sql.toml',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      workspaceSearch: workspaceSearchFixture({ transcripts: 'sql' }),
      objectListFiltersByKind: testObjectListFiltersByKind({
        transcript: {
          ...defaultTranscriptListFilters,
          projectId: 'project_sql',
          sort: 'recorded',
          direction: 'asc',
        },
      }),
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'transcript',
      search: 'sql',
      filters: expect.objectContaining({
        archive: 'active',
        projectId: 'project_sql',
        today: '2026-06-27',
      }),
      sort: [{ field: 'date', direction: 'asc' }],
    }))
    expect(result.current.rows.transcript.map((transcript) => transcript.id)).toEqual(['transcript_sql'])
  })

  it('loads document list rows from the read model instead of full document objects', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'source'
        ? [{
            kind: 'source',
            id: 'source_sql',
            title: 'SQL Source',
            name: 'SQL Source',
            mediaType: 'pdf',
            uri: 'https://example.test/sql.pdf',
            projectId: 'project_sql',
            canonicalUri: 'https://example.test/sql.pdf',
            originalFileName: 'sql.pdf',
            pageCount: 4,
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'source/source_sql.toml',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      workspaceSearch: workspaceSearchFixture({ sources: 'sql' }),
      objectListFiltersByKind: testObjectListFiltersByKind({
        source: {
          ...defaultSourceListFilters,
          archive: 'withArchived',
        },
      }),
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'source',
      search: 'sql',
      filters: expect.objectContaining({
        archive: 'withArchived',
      }),
      sort: [{ field: 'updatedAt', direction: 'desc' }],
    }))
    expect(result.current.rows.source.map((document) => document.id)).toEqual(['source_sql'])
  })

  it('loads paper list rows from the read model instead of full paper objects', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'paper'
        ? [{
            kind: 'paper',
            id: 'paper_sql',
            title: 'SQL Paper',
            name: 'SQL Paper',
            date: '2026-06-27',
            participants: [],
            projectId: 'project_sql',
            taskId: undefined,
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'paper/paper_sql.toml',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      workspaceSearch: workspaceSearchFixture({ papers: 'sql' }),
      objectListFiltersByKind: testObjectListFiltersByKind({
        paper: {
          ...defaultPaperListFilters,
          projectId: 'project_sql',
          sort: 'recorded',
          direction: 'asc',
        },
      }),
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'paper',
      search: 'sql',
      filters: expect.objectContaining({
        archive: 'active',
        projectId: 'project_sql',
        today: '2026-06-27',
      }),
      sort: [{ field: 'date', direction: 'asc' }],
    }))
    expect(result.current.rows.paper.map((paper) => paper.id)).toEqual(['paper_sql'])
  })

  it('loads task filter options from the read model instead of full task objects', () => {
    const queryListFilterOptions = vi.fn((_args: { kind: string }) => ({
      options: {
        projectIds: ['project_sql'],
        assigneeIds: ['person_sql'],
      },
    }))
    const readModelView = readModelViewFixture({ queryListFilterOptions })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      tasks: [recordWithDefaults('task', {
        id: 'task_full_object',
        name: 'Full object should not source options',
        status: 'open',
        assignees: ['person_full_object'],
        urgent: false,
        projectId: 'project_full_object',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:00:00.000Z',
        pinned: false,
        archived: false,
      })],
    })))

    expect(queryListFilterOptions).toHaveBeenCalledExactlyOnceWith({ kind: 'task' })
    expect(result.current.taskListProjectOptions).toEqual(['project_sql'])
    expect(result.current.taskListAssigneeOptions).toEqual(['person_sql'])
  })

  it('routes recognized task natural-language global search through SQL rows', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'task'
          ? [{
            kind: 'task',
            id: 'task_sql',
            title: 'SQL task',
            name: 'SQL task',
            status: 'open',
            assignees: [{ id: 'person_riley', name: 'Riley Tan', exists: true }],
            urgent: false,
            projectId: '',
            parentTaskId: '',
            sequence: 0,
            transcriptId: '',
            dueDate: '2026-06-28',
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'task/task_sql.toml',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
          : []
      return readModelListResult(input, rows)
    })
    const riley = { id: 'person_riley', firstName: 'Riley', lastName: 'Tan', emails: [], favorite: false, archived: false, createdAt: '2026-06-27T09:00:00.000Z', updatedAt: '2026-06-27T09:00:00.000Z' }
    const queryPersonNameMatches = ({ query }: { query: string }): PersonNameMatches => ({ name: [], firstName: query === 'Riley' ? [riley] : [], prefix: [], fuzzy: [] })
    const readModelView = readModelViewFixture({ queryListRows, queryPersonNameMatches })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      globalSearchQuery: 'tasks assigned to Riley due tomorrow',
      globalSearchFilters: { kinds: ['task'], archive: 'active' },
      tasks: [recordWithDefaults('task', {
        id: 'task_full_object',
        name: 'Full object should not be searched',
        status: 'open',
        assignees: ['person_riley'],
        urgent: false,
        dueDate: '2026-06-28',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:00:00.000Z',
        pinned: false,
        archived: false,
      })],
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'person',
      search: '',
      filters: expect.objectContaining({ archive: 'active' }),
    }))
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      search: '',
      filters: expect.objectContaining({
        assigneeId: 'person_riley',
        dueDate: '2026-06-28',
        status: 'all',
      }),
    }))
    expect(result.current.globalSearchRows.map((row) => row.id)).toEqual(['task_sql'])
  })

  it('routes recognized note natural-language global search through SQL rows', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'note'
        ? [{
            kind: 'note',
            id: 'note_sql',
            title: 'SQL note',
            body: 'SQL note',
            people: [],
            sequence: 0,
            taskId: '',
            projectId: '',
            transcriptId: '',
            createdAt: '2026-06-27T10:00:00.000Z',
            updatedAt: '2026-06-27T10:00:00.000Z',
            path: 'note/note_sql.md',
            pinned: false,
            archived: false,
            fields: {},
          } as unknown as ReadModelListRow<typeof input.kind>]
        : []
      return readModelListResult(input, rows)
    })
    const readModelView = readModelViewFixture({ queryListRows })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      globalSearchQuery: 'notes about launch',
      globalSearchFilters: { kinds: ['note'], archive: 'active' },
    })))

    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'note',
      search: 'launch',
      filters: expect.objectContaining({ archive: 'active' }),
    }))
    expect(result.current.globalSearchRows.map((row) => row.id)).toEqual(['note_sql'])
  })

  it('loads general list filter option ids from SQL instead of full workspace objects', () => {
    const objectIdsForKind = vi.fn(({ kind }: { kind: string }) => {
      if (kind === 'project') return ['project_sql']
      if (kind === 'person') return ['person_sql']
      if (kind === 'task') return ['task_sql']
      if (kind === 'transcript') return ['transcript_sql']
      return []
    })
    const readModelView = readModelViewFixture({ objectIdsForKind })

    const { result } = renderHook(() => useDerivedFilteredLists(defaultDeps({
      readModelView,
      tasks: [recordWithDefaults('task', {
        id: 'task_full_object',
        name: 'Full task should not source options',
        status: 'open',
        assignees: [],
        urgent: false,
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:00:00.000Z',
        pinned: false,
        archived: false,
      })],
    })))

    expect(result.current.listProjectOptions).toEqual(['project_sql'])
    expect(result.current.listPersonOptions).toEqual(['person_sql'])
    expect(result.current.listTaskOptions).toEqual(['task_sql'])
    expect(result.current.listTranscriptOptions).toEqual(['transcript_sql'])
  })
})

function defaultDeps(overrides: Partial<DerivedFilteredListsDeps> = {}): DerivedFilteredListsDeps {
  return {
    taskListToday: '2026-06-27',
    readModelView: readModelViewFixture(),
    workspaceSearch: {
      tasks: '',
      notes: '',
      people: '',
      projects: '',
      transcripts: '',
      papers: '',
      sources: '',
      chats: '',
    },
    objectListFiltersByKind: testObjectListFiltersByKind(),
    globalSearchQuery: '',
    globalSearchFilters: { archive: 'active' },
    tasks: [],
    draftField: (_key, _field, fallback) => fallback,
    objectFieldDrafts: {},
    ...overrides,
  }
}

function testObjectListFiltersByKind(overrides: Partial<ObjectListFiltersByKind> = {}): ObjectListFiltersByKind {
  return {
    ...defaultObjectListFiltersByKind(),
    ...overrides,
  }
}

function workspaceSearchFixture(overrides: Partial<DerivedFilteredListsDeps['workspaceSearch']> = {}): DerivedFilteredListsDeps['workspaceSearch'] {
  return {
    tasks: '',
    notes: '',
    people: '',
    projects: '',
    transcripts: '',
    papers: '',
    sources: '',
    chats: '',
    ...overrides,
  }
}

/** A read-model view over spies (each stands in for one operation the hook reads through). */
function readModelViewFixture(overrides: {
  queryGlobalSearchRows?: (query: string, options?: ReadModelGlobalSearchOptions) => WorkspaceIndexSearchRow[]
  queryListRows?: ReadModelListRowsHandler
  queryListFilterOptions?: (args: { kind: string }) => { options: Record<string, string[]> }
  queryPersonNameMatches?: (args: { query: string }) => PersonNameMatches
  objectIdsForKind?: (args: { kind: string }) => string[]
} = {}): ReadModelView {
  const queryGlobalSearchRows = overrides.queryGlobalSearchRows ?? vi.fn(() => [])
  const queryListRows = overrides.queryListRows ?? readModelQueryListRowsSpy()
  const queryListFilterOptions = overrides.queryListFilterOptions ?? vi.fn(() => ({ options: { projectIds: [], assigneeIds: [] } }))
  return fakeReadModelView({
    globalSearchRows: ({ query, options }) => queryGlobalSearchRows(query, options),
    listRows: ({ input }) => queryListRows(input) as never,
    listFilterOptions: (args) => queryListFilterOptions(args) as never,
    objectIdsForKind: (args) => overrides.objectIdsForKind?.(args) ?? [],
    indexTableNames: () => [],
    ...(overrides.queryPersonNameMatches ? { personNameMatches: overrides.queryPersonNameMatches } : {}),
  })
}
