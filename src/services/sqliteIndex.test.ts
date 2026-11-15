import { recordWithDefaults } from '../domain/newRecord'
import { afterEach, describe, expect, it } from 'vitest'
import { addDaysToDateKey, localDateFromKey, localDateKey } from '../domain/dateKeys'
import { compareCodePoints } from '../domain/compareCodePoints'
import { objectSchemas } from '../domain/objectSchemas'
import { ownerTableName } from './readModel/schema'
import { openNodeSqliteConnection } from './readModel/nodeSqliteConnection'
import { insertUsageRecord, installUsageStoreSchema, kindFromTable, poutineIndexSchemaVersion, usageStoreSchemaVersion, workspaceIndexSchemaVersion } from './sqliteIndex'
import type { VaultFileSource } from './deviceIndex/platform'
import { loadVaultIndexData } from './deviceIndex/vaultIndexFiles'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import type { NoteRecord, PaperRecord, PersonRecord, ProjectRecord, SessionDocument, TaskRecord, TranscriptRecord, UsageRecord } from '../domain/types'
import { queryCalendarRows, queryGlobalSearchRowsFromDb, queryListRows } from './readModel/queries'
import { readOnlySqlConsoleQuery } from './readModel/sqlConsole'
import type { ListQueryInput, ReadModelGlobalSearchOptions, ReadModelListKind } from './readModel/types'
import { testReadModelDb } from '../test/readModelTestDb'
import type { PoutineIndex } from './sqliteIndex'
import { at } from '../test/at';

function calendarDay(value: string): string | undefined {
  if (!value) return undefined
  if (!value.includes('T')) return value.slice(0, 10)
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? undefined : localDateKey(instant)
}

/** Calendar rows through the read-model query the index owns, not the app calendar view. */
function indexedCalendarRows(
  index: PoutineIndex,
  input: { query: string; kinds: ReadonlyArray<'task' | 'note' | 'transcript'>; openTasksOnly: boolean },
  range: { from: string; to: string },
) {
  const fromMidnight = localDateFromKey(range.from)
  const toNext = localDateFromKey(addDaysToDateKey(range.to, 1))
  if (!fromMidnight || !toNext) throw new Error(`Not a calendar range: ${range.from}..${range.to}`)
  const result = queryCalendarRows(testReadModelDb(index), {
    from: range.from,
    to: range.to,
    fromInstant: fromMidnight.toISOString(),
    toInstant: toNext.toISOString(),
    search: input.query,
    kinds: input.kinds.map((kind) => ({
      kind,
      filters: { archive: 'active', ...(kind === 'task' ? { status: input.openTasksOnly ? 'notDone' : 'all' } : {}) },
    })),
  })
  return result.rows.flatMap((row) => {
    const date = calendarDay(row.value)
    return date && date >= range.from && date <= range.to ? [{ kind: row.kind, id: row.id, date }] : []
  }).sort((left, right) => compareCodePoints(left.date, right.date) || compareCodePoints(left.kind, right.kind) || compareCodePoints(left.id, right.id))
}

// The index's reads run through the read-model query functions (the operations the
// read-model client sends), over the index's own connection and vault.
function listRows<K extends ReadModelListKind>(index: PoutineIndex, input: ListQueryInput<K>) {
  return queryListRows(testReadModelDb(index), input)
}

function globalSearch(index: PoutineIndex, query: string, options: ReadModelGlobalSearchOptions = {}) {
  return queryGlobalSearchRowsFromDb(testReadModelDb(index), query, options)
}

function sqlConsole(index: PoutineIndex, sql: string) {
  return readOnlySqlConsoleQuery(testReadModelDb(index), sql)
}

describe('sqlite workspace index', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('an unknown index table is not a task', () => {
    expect(kindFromTable('not_a_table')).toBeNull()
    expect(kindFromTable('task')).toBeNull()
    expect(kindFromTable(objectSchemas.task.tableName)).toBe('task')
    expect(kindFromTable(objectSchemas.note.tableName)).toBe('note')
    expect(kindFromTable(ownerTableName('chat'))).toBe('chat')
  })

  it('creates schema-backed object tables and searches indexed rows', async () => {
    const index = await createSqliteIndex()
    const session: SessionDocument = {
      id: 'session_00000001',
      title: 'Work',
      path: '/vault/sessions/session_00000001.yaml',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      tags: [],
      raw: '',
      things: [],
    }

    const person: PersonRecord = recordWithDefaults('person', {
      id: 'person_riley',
      firstName: 'Riley',
      lastName: '',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    })
    const personWithOverlappingId: PersonRecord = recordWithDefaults('person', {
      id: 'person_riley_extra',
      firstName: 'Zara',
      lastName: '',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    })
    const project: ProjectRecord = recordWithDefaults('project', {
      id: 'project_poutine',
      name: 'Poutine',
      description: '',
      members: ['person_riley'],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    })
    const ownedProject: ProjectRecord = recordWithDefaults('project', {
      id: 'project_owned',
      name: 'Owned project',
      description: '',
      members: [],
      ownerId: 'person_riley',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:30:00.000Z',
    })
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_00000001',
      name: 'Review launch plan',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: ['person_riley'],
      dueDate: '2026-05-20',
      urgent: true,
      projectId: 'project_poutine',
      transcriptId: 'transcript_260521_0900',
    })
    const taskWithOverlappingAssignee: TaskRecord = recordWithDefaults('task', {
      id: 'task_00000002',
      name: 'Review separate item',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:30:00.000Z',
      pinned: true,
      status: 'done',
      assignees: ['person_riley_extra'],
      dueDate: '',
      urgent: false,
    })
    const transcript: TranscriptRecord = {
      id: 'transcript_260521_0900',
      name: 'Launch standup',
      date: '2026-05-21',
      projectId: 'project_poutine',
      taskId: 'task_00000001',
      participants: ['person_riley'],
      transcript: 'Riley will review the launch plan.',
      taskSuggestions: [{
        title: 'Review launch plan',
        assignees: ['person_riley'],
        dueDate: '2026-05-21',
        urgent: false,
      }],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T02:00:00.000Z',
    }
    const transcriptWithOverlappingParticipant: TranscriptRecord = {
      id: 'transcript_260522_0900',
      name: 'Other standup',
      date: '2026-05-22',
      participants: ['person_riley_extra'],
      transcript: 'Zara will review a separate item.',
      taskSuggestions: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:30:00.000Z',
    }
    const note: NoteRecord = recordWithDefaults('note', {
      id: 'note_00000001',
      body: 'Add evidence links.',
      taskId: 'task_00000001',
      people: ['person_riley'],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T03:00:00.000Z',
    })
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Launch paper',
      projectId: 'project_poutine',
      taskId: 'task_00000001',
      participants: ['person_riley'],
      rows: [
        { rowId: 'row_1', type: 'task', objectId: 'task_00000001', height: 88, title: 'Review launch plan', assigneeId: 'person_riley', urgent: true, dueDate: '2026-05-20' },
        { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 120, body: 'Paper note evidence' },
      ],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T04:00:00.000Z',
    })

    index.indexWorkspace([session], [{
      remoteId: 'chat_260509_120000_0a0a',
      title: 'Launch chat',
      pinned: true,
      updatedAt: '2026-05-09T01:00:00.000Z',
      path: '/vault/chats/chats_260509_010000.json',
      messageText: 'Confirm launch checklist with Riley.',
      messageCount: 3,
      context: { projectId: 'project_poutine' },
      projectId: 'project_poutine',
    }], [person, personWithOverlappingId, project, ownedProject, task, taskWithOverlappingAssignee, transcript, transcriptWithOverlappingParticipant, note, page])

    expect(listRows(index, { kind: 'task', search: 'launch', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'task_00000001', name: 'Review launch plan' }])
    expect(listRows(index, { kind: 'task', search: '@riley', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000001'])
    expect(listRows(index, { kind: 'task', filters: { assigneeId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000001'])
    expect(listRows(index, { kind: 'transcript', filters: { participantId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_260521_0900'])
    expect(listRows(index, { kind: 'transcript', filters: { projectId: 'project_poutine' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_260521_0900'])
    expect(listRows(index, { kind: 'transcript', filters: { taskId: 'task_00000001' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_260521_0900'])
    expect(listRows(index, { kind: 'task', search: '#poutine', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000001'])
    expect(listRows(index, { kind: 'task', search: '~2026-05-20', page: { limit: 20, offset: 0 } }).rows).toEqual([])
    expect(globalSearch(index, '2026-05-21', { kinds: ['task'] })).toEqual([])
    expect(globalSearch(index, 'open', { kinds: ['task'] })).toEqual([])
    expect(listRows(index, { kind: 'task', sort: [{ field: 'updatedAt', direction: 'desc' }], page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_00000002', 'task_00000001'])
    expect(listRows(index, { kind: 'note', search: 'evidence', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'note_00000001', title: 'Add evidence links.', excerpt: 'Add evidence links.' }])
    expect(listRows(index, { kind: 'note', search: 'evidence', filters: { taskId: 'task_00000001' }, page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'note_00000001' }])
    expect(listRows(index, { kind: 'note', filters: { personId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['note_00000001'])
    expect(listRows(index, { kind: 'note', search: 'evidence', filters: { taskId: 'task_missing01' }, page: { limit: 20, offset: 0 } }).rows).toEqual([])
    expect(globalSearch(index, 'task_00000001', { kinds: ['note'] })).toEqual([])
    expect(globalSearch(index, 'note_00000001', { kinds: ['note'] })).toEqual([])
    expect(listRows(index, { kind: 'person', search: 'riley', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'person_riley', firstName: 'Riley' }])
    expect(listRows(index, { kind: 'project', search: 'poutine', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'project_poutine', name: 'Poutine' }])
    expect(listRows(index, { kind: 'project', filters: { personId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id).sort()).toEqual(['project_owned', 'project_poutine'])
    expect(listRows(index, { kind: 'project', filters: { ownerId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['project_owned'])
    expect(listRows(index, { kind: 'transcript', search: 'launch standup', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'transcript_260521_0900', name: 'Launch standup' }])
    expect(globalSearch(index, 'riley', { kinds: ['transcript'] })).toMatchObject([{ id: 'transcript_260521_0900', title: 'Launch standup' }])
    expect(listRows(index, { kind: 'paper', search: 'launch paper', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'paper_00000001', name: 'Launch paper' }])
    expect(globalSearch(index, 'paper note evidence', { kinds: ['paper'] })).toEqual([])
    expect(listRows(index, { kind: 'paper', filters: { participantId: 'person_riley' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['paper_00000001'])
    expect(listRows(index, { kind: 'paper', filters: { projectId: 'project_poutine' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['paper_00000001'])
    expect(listRows(index, { kind: 'paper', filters: { taskId: 'task_00000001' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['paper_00000001'])
    expect(listRows(index, { kind: 'chat', search: 'launch', page: { limit: 20, offset: 0 } }).rows).toMatchObject([{ id: 'chat_260509_120000_0a0a', title: 'Launch chat' }])
    expect(listRows(index, { kind: 'chat', filters: { projectId: 'project_poutine' }, page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['chat_260509_120000_0a0a'])
    expect(listRows(index, { kind: 'chat', filters: { projectId: 'project_missing' }, page: { limit: 20, offset: 0 } }).rows).toEqual([])
    expect(globalSearch(index, 'launch', { kinds: ['task', 'note', 'transcript'], sort: 'updated', direction: 'desc' }).map((row) => row.id)).toEqual([
      'note_00000001',
      'transcript_260521_0900',
      'task_00000001',
    ])
    expect(globalSearch(index, '2026-05-20', { kinds: ['task', 'note', 'transcript'] })).toEqual([])
    expect(globalSearch(index, 'checklist', { kinds: ['chat'] })).toMatchObject([{ id: 'chat_260509_120000_0a0a', kind: 'chat' }])
    expect(() => globalSearch(index, 'checklist -', { kinds: ['chat', 'task', 'note', 'transcript'] })).not.toThrow()
    expect(indexedCalendarRows(index, { query: '@missing', kinds: ['task'], openTasksOnly: true }, { from: '2026-05-01', to: '2026-05-31' })).toEqual([])
    expect(indexedCalendarRows(index, { query: 'riley', kinds: ['task', 'transcript', 'note'], openTasksOnly: true }, { from: '2026-05-01', to: '2026-05-31' })).toEqual([
      { kind: 'task', id: 'task_00000001', date: '2026-05-20' },
      { kind: 'transcript', id: 'transcript_260521_0900', date: '2026-05-21' },
    ])
    expect(sqlConsole(index, 'select messageText from chats')).toEqual([{
      columns: ['messageText'],
      values: [['confirm launch checklist with riley.']],
    }])
    expect(at(at(sqlConsole(index, 'select messageText from chats'), 0).values, 0)[0]).not.toContain('/vault/chats')
    expect(at(at(sqlConsole(index, 'select messageText from chats'), 0).values, 0)[0]).not.toContain('2026-05-09')
    expect(at(sqlConsole(index, 'pragma table_info(tasks)'), 0).values.map((row) => row[1])).not.toContain('searchText')
    expect(at(sqlConsole(index, 'pragma table_info(tasks)'), 0).values.map((row) => row[1])).toContain('pinned')
    expect(at(sqlConsole(index, 'pragma table_info(chats)'), 0).values.map((row) => row[1])).toContain('pinned')
    expect(at(sqlConsole(index, 'pragma table_info(chats)'), 0).values.map((row) => row[1])).toContain('projectId')
    expect(sqlConsole(index, "select projectId from chats where id = 'chat_260509_120000_0a0a'")).toEqual([{
      columns: ['projectId'],
      values: [['project_poutine']],
    }])
    expect(sqlConsole(index, "select pinned from chats where id = 'chat_260509_120000_0a0a'")).toEqual([{
      columns: ['pinned'],
      values: [[1]],
    }])
    expect(at(sqlConsole(index, 'pragma table_info(notes)'), 0).values.map((row) => row[1])).not.toContain('searchText')
    expect(sqlConsole(index, "select name from sqlite_master where name = 'search_documents'")).toEqual([])
    expect(sqlConsole(index, "select name, status from tasks where id = 'task_00000001'")).toEqual([{
      columns: ['name', 'status'],
      values: [['Review launch plan', 'open']],
    }])
    expect(() => sqlConsole(index, 'delete from tasks')).toThrow(/Only read-only SQL/)
  })

  it('indexes empty notes with the New Note display title instead of the slug', async () => {
    const index = await createSqliteIndex()
    const note: NoteRecord = recordWithDefaults('note', {
      id: 'note_empty001',
      body: '',
      people: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T03:00:00.000Z',
    })

    index.indexWorkspace([], [], [note])

    expect(listRows(index, { kind: 'note', page: { limit: 20, offset: 0 } }).rows.find((row) => row.id === note.id)).toMatchObject({
      id: note.id,
      title: '',
      excerpt: '',
    })
    expect(globalSearch(index, '', { kinds: ['note'] }).find((row) => row.id === note.id)).toMatchObject({
      id: note.id,
      title: 'New Note',
    })
  })

  it('paginates search rows and treats long special-character input as user text', async () => {
    const index = await createSqliteIndex()
    const task = (id: string, name: string, updatedAt: string): TaskRecord => (recordWithDefaults('task', {
      id,
      name,
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt,
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    }))

    index.indexWorkspace([], [], [
      task('task_00000001', 'Alpha launch prep', '2026-05-09T00:01:00.000Z'),
      task('task_00000002', 'Beta launch prep', '2026-05-09T00:02:00.000Z'),
      task('task_00000003', 'Gamma launch prep', '2026-05-09T00:03:00.000Z'),
      task('task_00000004', 'Delta launch prep', '2026-05-09T00:04:00.000Z'),
    ])

    expect(globalSearch(index, '', { kinds: ['task'], sort: 'updated', direction: 'desc', limit: 2 }).map((row) => row.id)).toEqual([
      'task_00000004',
      'task_00000003',
    ])
    expect(globalSearch(index, '', { kinds: ['task'], sort: 'updated', direction: 'desc', limit: 2, offset: 2 }).map((row) => row.id)).toEqual([
      'task_00000002',
      'task_00000001',
    ])

    const longSpecialInput = `${'launch '.repeat(120)}"unterminated (NEAR OR) * - + : [] {}`
    expect(() => globalSearch(index, longSpecialInput, { kinds: ['task'], limit: 2 })).not.toThrow()
    expect(globalSearch(index, longSpecialInput, { kinds: ['task'], limit: 2 }).length).toBeLessThanOrEqual(2)
  })

  it('handles large vault search, pagination, and incremental deletion without leaking stale rows', async () => {
    const index = await createSqliteIndex()
    const tasks = Array.from({ length: 250 }, (_, index): TaskRecord => {
      const ordinal = String(index + 1).padStart(3, '0')
      const id = `task_${String(index + 1).padStart(8, '0')}`
      return recordWithDefaults('task', {
        id,
        name: `Large vault task ${ordinal} launch checklist`,
        createdAt: '2026-05-09T00:00:00.000Z',
        updatedAt: `2026-05-09T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
        status: index % 3 === 0 ? 'done' : 'open',
        assignees: index % 2 === 0 ? ['person_riley'] : [],
        dueDate: '',
        urgent: index % 10 === 0,
      })
    })

    index.indexWorkspace([], [], tasks, '/vault')

    expect(globalSearch(index, 'launch checklist', { kinds: ['task'], limit: 25 })).toHaveLength(25)
    expect(globalSearch(index, '', { kinds: ['task'], sort: 'updated', direction: 'desc', limit: 10, offset: 10 })).toHaveLength(10)
    expect(listRows(index, { kind: 'task', filters: { assigneeId: 'person_riley' }, page: { limit: 200, offset: 0 } }).rows).toHaveLength(125)

    index.indexWorkspaceDelta({
      root: '/vault',
      deletedPaths: [
        '/vault/task/task_00000001.toml',
        '/vault/task/task_00000002.toml',
        '/vault/task/task_00000003.toml',
      ],
    })

    expect(globalSearch(index, 'launch checklist', { kinds: ['task'], limit: 300 })).toHaveLength(247)
    expect(listRows(index, { kind: 'task', page: { limit: 300, offset: 0 } }).rows.map((row) => row.id)).not.toEqual(expect.arrayContaining([
      'task_00000001',
      'task_00000002',
      'task_00000003',
    ]))
  })

  it('logs audit breadcrumbs before unusually broad sqlite deletes', async () => {
    const index = await createSqliteIndex()
    const task = (id: string): TaskRecord => (recordWithDefaults('task', {
      id,
      name: id,
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
      status: 'open',
      assignees: [],
      dueDate: '',
      urgent: false,
    }))
    const tasks = Array.from({ length: 6 }, (_, index) => task(`task_${String(index + 1).padStart(8, '0')}`))
    index.indexWorkspace([], [], tasks, '/vault')

    const rebuildLogs = index.indexWorkspace([], [], [], '/vault')

    expect(rebuildLogs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'sqlite.audit',
        action: 'audit',
        reason: 'delete-missing-rows',
        table: 'tasks',
        kind: 'task',
        desiredCount: 0,
        staleCount: 6,
      }),
    ]))
    expect(rebuildLogs.find((log) => log.event === 'sqlite.audit' && log.reason === 'delete-missing-rows')).toMatchObject({
      sampleIds: expect.arrayContaining(['task_00000001']),
      samplePaths: expect.arrayContaining(['task/task_00000001.toml']),
    })

    index.indexWorkspace([], [], tasks, '/vault')
    const deleteLogs = index.indexWorkspaceDelta({
      root: '/vault',
      deletedPaths: tasks.map((item) => `/vault/task/${item.id}.toml`),
    })

    expect(deleteLogs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'sqlite.audit',
        action: 'audit',
        reason: 'delete-by-paths',
        table: 'tasks',
        kind: 'task',
        requestedPathCount: 6,
        matchedCount: 6,
      }),
    ]))
    expect(deleteLogs.find((log) => log.event === 'sqlite.audit' && log.reason === 'delete-by-paths')).toMatchObject({
      sampleRequestedPaths: expect.arrayContaining(['task/task_00000001.toml']),
      sampleMatchedIds: expect.arrayContaining(['task_00000001']),
      sampleMatchedPaths: expect.arrayContaining(['task/task_00000001.toml']),
    })
  })

  it('logs model invocations with timing and concurrency fields', async () => {
    const index = await createSqliteIndex()
    const record: UsageRecord = {
      id: 'usage_00000001',
      source: 'eval',
      provider: 'ollama',
      model: 'qwen3.6:27b',
      baseUrl: 'http://localhost:11434',
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 5,
      latencyMs: 1_200,
      durationMs: 1_250,
      loadDurationMs: 50,
      promptEvalDurationMs: 400,
      evalDurationMs: 800,
      prompt: 'user: Evaluate this task.',
      promptCharacters: 25,
      response: '[]',
      responseCharacters: 2,
      status: 'ok',
      startedAt: '2026-05-18T10:00:00.000Z',
      completedAt: '2026-05-18T10:00:01.250Z',
      openParallelRequestsAtStart: 1,
      openParallelRequestsPeak: 2,
      openParallelRequestsAtEnd: 1,
      requestOptions: { ollamaOptions: { temperature: 0 } },
      sessionId: 'session_00000001',
      taskId: 'task_00000001',
      createdAt: '2026-05-18T10:00:01.250Z',
    }

    expect(installUsageStoreSchema(index.db)).toBe(false)
    expect(poutineIndexSchemaVersion(index.db)).toBe(workspaceIndexSchemaVersion)
    insertUsageRecord(index.db, record)
    const result = at(sqlConsole(index, "select * from usage_logs where id = 'usage_00000001'"), 0)
    const row = Object.fromEntries(result.columns.map((column, index) => [column, at(result.values, 0)[index]]))

    expect(row).toMatchObject({
      source: 'eval',
      provider: 'ollama',
      model: 'qwen3.6:27b',
      base_url: 'http://localhost:11434',
      input_tokens: 100,
      output_tokens: 20,
      cached_tokens: 5,
      latency_ms: 1200,
      duration_ms: 1250,
      prompt_characters: 25,
      response_characters: 2,
      open_parallel_requests_at_start: 1,
      open_parallel_requests_peak: 2,
      open_parallel_requests_at_end: 1,
      session_id: 'session_00000001',
      task_id: 'task_00000001',
    })
    expect(row.request_options).toBe('{"ollamaOptions":{"temperature":0}}')
  })

  it('stamps a new usage store and does not add columns to another database', () => {
    const fresh = openNodeSqliteConnection(':memory:')
    try {
      expect(installUsageStoreSchema(fresh)).toBe(true)
      expect(poutineIndexSchemaVersion(fresh)).toBe(usageStoreSchemaVersion)
      expect(installUsageStoreSchema(fresh)).toBe(true)
    } finally {
      fresh.close()
    }

    const other = openNodeSqliteConnection(':memory:')
    try {
      other.exec('create table usage_logs (id text)')
      other.exec('pragma user_version = 2')
      expect(installUsageStoreSchema(other)).toBe(false)
      expect(poutineIndexSchemaVersion(other)).toBe(2)
      expect(other.all('pragma table_info(usage_logs)').map((row) => String(row.name))).toEqual(['id'])
    } finally {
      other.close()
    }

    const partial = openNodeSqliteConnection(':memory:')
    try {
      partial.exec('create table usage_logs (id text)')
      expect(installUsageStoreSchema(partial)).toBe(false)
      expect(poutineIndexSchemaVersion(partial)).toBe(0)
      expect(partial.all('pragma table_info(usage_logs)').map((row) => String(row.name))).toEqual(['id'])
    } finally {
      partial.close()
    }
  })

  it('validates workspace objects before indexing them into sqlite', async () => {
    const index = await createSqliteIndex()

    expect(() => index.indexWorkspace([], [], [recordWithDefaults('project', {
      id: 'project_Client Portal',
      name: 'Client Portal',
      description: '',
      members: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    })])).toThrow(/Invalid ID for id/)
  })

  it("chat search finds a message that's only in the .jsonl", async () => {
    const index = await createSqliteIndex()
    const chatId = 'chat_260509_120000_0a0a'
    const files: Record<string, string> = {
      [`chat/${chatId}.json`]: JSON.stringify({ format: 'poutine.chat.v1', id: chatId, title: 'Plain title', createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z', messages: [] }),
      [`chat/${chatId}.jsonl`]: `${JSON.stringify({ id: 'msg_1', role: 'user', content: [{ type: 'text', text: 'zebracrossing proposal' }], createdAt: '2026-05-09T12:00:00.000Z', status: { type: 'complete', reason: 'stop' } })}\n`,
    }
    const source: VaultFileSource = {
      isDirectory: () => true,
      list: () => Object.keys(files).map((path) => `/vault/${path}`),
      read: (path) => (files[path.slice('/vault/'.length)] === undefined ? { missing: true } : { text: files[path.slice('/vault/'.length)] as string }),
    }
    const { chats } = loadVaultIndexData(source, '/vault')
    index.indexWorkspace([], chats, [], '/vault')
    expect(queryGlobalSearchRowsFromDb(testReadModelDb(index), 'zebracrossing', { limit: 10 }).map((row) => row.id)).toEqual([chatId])
  })

  it('logs file-derived database changes and writes nothing for an unchanged vault', async () => {
    const index = await createSqliteIndex()
    const chat = { remoteId: 'chat_260509_120000_0a0a', title: 'Launch chat', updatedAt: '2026-05-09T01:00:00.000Z', path: '/vault/chats/chats_260509_010000.json', messageText: 'Launch discussion' }
    const person = recordWithDefaults('person', { id: 'person_riley', firstName: 'Riley', lastName: '', createdAt: '2026-05-09T00:00:00.000Z', updatedAt: '2026-05-09T00:00:00.000Z' })

    expect(index.indexWorkspace([], [chat], [person], '/vault')).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'sqlite.insert', source: 'vault-file', table: 'people', id: 'person_riley', path: 'person/person_riley.toml' }),
      expect.objectContaining({ event: 'sqlite.insert', source: 'chat-file', table: 'chats', id: 'chat_260509_120000_0a0a', path: 'chats/chats_260509_010000.json' }),
    ]))
    expect(index.indexWorkspace([], [chat], [person], '/vault').filter((log) => log.event !== 'sqlite.audit')).toEqual([])
    expect(index.indexWorkspace([], [], [], '/vault')).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'sqlite.delete', source: 'vault-file', table: 'people', kind: 'person', id: 'person_riley', path: 'person/person_riley.toml' }),
      expect.objectContaining({ event: 'sqlite.delete', source: 'chat-file', table: 'chats', kind: 'chat', id: 'chat_260509_120000_0a0a', path: 'chats/chats_260509_010000.json' }),
    ]))
  })

  it('applies incremental file deltas without sweeping unchanged rows', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspace([], [{
      remoteId: 'chat_260509_120000_0a0a',
      title: 'Launch chat',
      updatedAt: '2026-05-09T01:00:00.000Z',
      path: '/vault/chats/chats_260509_010000.json',
      messageText: 'Launch discussion',
    }], [recordWithDefaults('person', {
      id: 'person_riley',
      firstName: 'Riley',
      lastName: '',
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    })], '/vault')

    const insertLogs = index.indexWorkspaceDelta({
      root: '/vault',
      objects: [recordWithDefaults('person', {
        id: 'person_mia',
        firstName: 'Mia',
        lastName: '',
        createdAt: '2026-05-09T00:00:00.000Z',
        updatedAt: '2026-05-09T00:05:00.000Z',
      })],
    })

    expect(insertLogs).toEqual([
      expect.objectContaining({ event: 'sqlite.insert', source: 'vault-file', table: 'people', id: 'person_mia' }),
    ])
    expect(listRows(index, { kind: 'person', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id).sort()).toEqual(['person_mia', 'person_riley'])
    expect(listRows(index, { kind: 'chat', search: 'launch', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['chat_260509_120000_0a0a'])

    const deleteLogs = index.indexWorkspaceDelta({
      root: '/vault',
      deletedPaths: [
        '/vault/person/person_riley.toml',
        '/vault/chats/chats_260509_010000.json',
      ],
    })

    expect(deleteLogs).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'sqlite.delete', source: 'vault-file', table: 'people', id: 'person_riley' }),
      expect.objectContaining({ event: 'sqlite.delete', source: 'chat-file', table: 'chats', id: 'chat_260509_120000_0a0a' }),
    ]))
    expect(listRows(index, { kind: 'person', page: { limit: 20, offset: 0 } }).rows.map((row) => row.id)).toEqual(['person_mia'])
    expect(listRows(index, { kind: 'chat', search: 'launch', page: { limit: 20, offset: 0 } }).rows).toEqual([])
  })

})
