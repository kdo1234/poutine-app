import { afterEach, describe, expect, it, vi } from 'vitest'
import { TASK_ASSIGNEE_NONE_FILTER_VALUE } from '../../domain/taskListFilters'
import { chatNoProjectFilterValue } from '../../domain/chatSearch'
import { formatLocalDate } from '../../domain/dateDisplay'
import { setTimeZoneForTests } from '../../domain/dateKeys'
import { sourceRecordFixture as sourceRecord, noteRecordFixture as noteRecord, paperRecordFixture as paperRecord, personRecordFixture as personRecord, projectRecordFixture as projectRecord, taskRecordFixture as taskRecord, transcriptRecordFixture as transcriptRecord } from '../../test/recordFixtures'
import { deriveKindSchema, explainReadModelQuery, explainTaskListQueryFromDb, getReadModelStatus, installReadModelSchema, queryAggregateRollup, queryGlobalSearchRowsFromDb, queryListFilterOptions, queryListRows, readModelListQueryKinds, resetReadModelCounters, upsertReadModelRows } from './index'
import type { ListQueryInput, ReadModelListKind } from './types'
import { objectKinds } from '../../domain/objectKindConfig'
import { dropFtsIndexEntry, nodeTestIndex, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'
import { at } from '../../test/at';

describe('read-model list query dispatch', () => {
  it('has a runtime query handler for every list kind', () => {
    expect([...readModelListQueryKinds].sort()).toEqual([...objectKinds, 'chat'].sort())
  })

  it('supports exact id filters for targeted reference hydration across object kinds', async () => {
    await expect(queryListRows(await seededNoteDb(), {
      kind: 'note',
      filters: { id: 'note_2', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['note_2'])
    await expect(queryListRows(await seededProjectDb(), {
      kind: 'project',
      filters: { id: 'project_child', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['project_child'])
    await expect(queryListRows(await seededPersonDb(), {
      kind: 'person',
      filters: { id: 'person_mira', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['person_mira'])
    await expect(queryListRows(await seededTranscriptDb(), {
      kind: 'transcript',
      filters: { id: 'transcript_beta', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['transcript_beta'])
    await expect(queryListRows(await seededPaperDb(), {
      kind: 'paper',
      filters: { id: 'paper_beta', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['paper_beta'])
    await expect(queryListRows(await seededDocumentDb(), {
      kind: 'source',
      filters: { id: 'source_archived', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)).toEqual(['source_archived'])
  })

  it('returns empty-with-error instead of fallback rows when remaining-kind schemas are unavailable', async () => {
    const vaultPath = '/tmp/poutine-vault'
    const cases: ReadModelListKind[] = ['person', 'transcript', 'paper', 'source', 'chat']

    for (const kind of cases) {
      resetReadModelCounters(vaultPath)
      const index = nodeTestIndex()
      index.db.run(`DROP TABLE IF EXISTS "${deriveKindSchema(kind).tableName}"`)

      const result = await queryListRows(testReadModelDb(index), {
        kind,
        page: { limit: 20, offset: 0 },
      } as ListQueryInput<ReadModelListKind>)

      expect(result.rows, kind).toEqual([])
      expect(result.totalCount, kind).toBe(0)
      expect(result.error, kind).toMatch(new RegExp(`${at(kind, 0).toUpperCase()}${kind.slice(1)} read-model query failed`))
      expect(getReadModelStatus(vaultPath).counters.fallbackAttemptCount, kind).toBe(0)
    }
  })

  it('includes explain diagnostics for remaining list kinds without falling back', async () => {
    const cases: Array<{ kind: ReadModelListKind; db: TestReadModelDb; input: Partial<ListQueryInput<ReadModelListKind>> }> = [
      { kind: 'person', db: await seededPersonDb(), input: { search: 'Riley', sort: [{ field: 'name', direction: 'asc' }] } },
      { kind: 'transcript', db: await seededTranscriptDb(), input: { filters: { projectId: 'project_alpha' }, sort: [{ field: 'date', direction: 'asc' }] } },
      { kind: 'paper', db: await seededPaperDb(), input: { filters: { projectId: 'project_alpha' }, sort: [{ field: 'date', direction: 'asc' }] } },
      { kind: 'source', db: await seededDocumentDb(), input: { filters: { projectId: 'project_alpha' }, sort: [{ field: 'updatedAt', direction: 'desc' }] } },
      { kind: 'chat', db: await seededChatDb(), input: { filters: { projectId: 'project_alpha' }, sort: [{ field: 'updatedAt', direction: 'desc' }] } },
    ]

    for (const { kind, db, input } of cases) {
      const result = await queryListRows(db, {
        kind,
        ...input,
        page: { limit: 20, offset: 0 },
        explain: true,
      } as ListQueryInput<ReadModelListKind>)
      const explainPlan = result.diagnostics?.explainPlan?.join('\n') ?? ''

      expect(result.error, kind).toBeUndefined()
      expect(result.diagnostics?.queryName, kind).toBe(`${kind}.list`)
      expect(explainPlan, kind).not.toMatch(/fallback/i)
      expect(explainPlan.length, kind).toBeGreaterThan(0)

      const publicExplain = await explainReadModelQuery(db, `${kind}.list` as const, input)
      expect(publicExplain.queryName, kind).toBe(`${kind}.list`)
      expect(publicExplain.plan.join('\n'), kind).not.toMatch(/fallback/i)
      expect(publicExplain.plan.length, kind).toBeGreaterThan(0)
    }
  })
})

describe('task read-model list queries', () => {
  it('filters, sorts, paginates, and hydrates related preview rows from SQL', async () => {
    const db = await seededTaskDb()

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { projectId: 'project_alpha', archive: 'active' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 1, offset: 0 },
    })

    expect(result.totalCount).toBe(2)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      id: 'task_1',
      name: 'Write SQL read model',
      project: { id: 'project_alpha', name: 'Alpha Project', exists: true },
      assignees: [{ id: 'person_riley', name: 'Riley Tan', exists: true }],
    })
    expect(result.diagnostics).toMatchObject({ queryName: 'task.list', rowCount: 1 })
  })

  it('searches task text and related project/person names without copied related labels', async () => {
    const db = await seededTaskDb()

    await expect(ids(db, 'read')).resolves.toEqual(['task_1'])
    await expect(ids(db, 'alpha')).resolves.toEqual(['task_1', 'task_2'])
    await expect(ids(db, 'mira')).resolves.toEqual(['task_2'])
  })

  it('searches related project and assignee names through related FTS tables when available', async () => {
    const db = await seededTaskDb()
    await expect(ids(db, 'alpha')).resolves.toEqual(['task_1', 'task_2'])
    await expect(ids(db, 'mira')).resolves.toEqual(['task_2'])
    // Out of the related FTS indexes, the names no longer match: the FTS tables answered.
    dropFtsIndexEntry(db, 'project', 'project_alpha')
    dropFtsIndexEntry(db, 'person', 'person_mira')

    await expect(ids(db, 'alpha')).resolves.toEqual([])
    await expect(ids(db, 'mira')).resolves.toEqual([])
  })

  it('handles FTS/LIKE special characters as user text without crashing', async () => {
    const db = await seededTaskDb()
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_special',
      name: 'Escape 100% of _ weird "tokens"',
      sequence: 3,
    }), 'task/task_special.toml')

    await expect(ids(db, '100% _ "tokens"')).resolves.toEqual(['task_special'])
    await expect(ids(db, '% _ "')).resolves.toEqual(expect.any(Array))
  })

  it('supports assignee and due-date filters', async () => {
    const db = await seededTaskDb()

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { assigneeId: 'person_mira', dueDate: '2026-07-02' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['task_2'])
  })

  it('treats unassigned tasks as current-user assignments and supports an explicit none assignee filter', async () => {
    const db = await seededTaskDb()
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_unassigned',
      name: 'Unassigned active task',
      assignees: [],
      sequence: 4,
    }), 'task/task_unassigned.toml')

    const currentUserResult = await queryListRows(db, {
      kind: 'task',
      filters: { assigneeId: 'person_riley', currentUserId: 'person_riley', archive: 'active' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })
    const noneResult = await queryListRows(db, {
      kind: 'task',
      filters: { assigneeId: TASK_ASSIGNEE_NONE_FILTER_VALUE, archive: 'active' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })

    expect(currentUserResult.rows.map((row) => row.id)).toEqual(['task_1', 'task_unassigned'])
    expect(noneResult.rows.map((row) => row.id)).toEqual(['task_unassigned'])
  })

  it('supports document filters for linked document sections', async () => {
    const db = await seededTaskDb()

    await expect(ids(db, '', { filters: { sourceId: 'source_alpha' } })).resolves.toEqual(['task_1'])
  })

  it('supports source paper filters for linked paper task sections', async () => {
    const db = await seededTaskDb()

    await expect(ids(db, '', { filters: { sourcePaperId: 'paper_alpha' } })).resolves.toEqual(['task_1'])
  })

  it('supports due-date range filters', async () => {
    const db = await seededTaskDb()

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { dueFrom: '2026-07-02', dueTo: '2026-07-02' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['task_2'])
  })

  it('treats not-done task filters as new or open only', async () => {
    const db = await seededTaskDb()
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_done',
      name: 'Done task',
      status: 'done',
      sequence: 4,
    }), 'task/task_done.toml')
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_blocked',
      name: 'Blocked task',
      status: 'blocked' as never,
      sequence: 5,
    }), 'task/task_blocked.toml')

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { status: 'notDone', archive: 'active' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['task_1', 'task_2'])
  })

  it('hydrates open subtask preview counts from SQL task rows', async () => {
    const db = await seededTaskDb()
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_1_child_open',
      name: 'Open child',
      parentTaskId: 'task_1',
      status: 'open',
      sequence: 10,
    }), 'task/task_1_child_open.toml')
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_1_child_done',
      name: 'Done child',
      parentTaskId: 'task_1',
      status: 'done',
      sequence: 11,
    }), 'task/task_1_child_done.toml')

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { id: 'task_1', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ id: 'task_1', openSubtaskCount: 1 })
  })

  it('loads distinct task filter options from task owner and join tables', async () => {
    const db = await seededTaskDb()

    expect(queryListFilterOptions(db, { kind: 'task' })).toEqual({
      options: {
        projectIds: ['project_alpha', 'project_beta'],
        assigneeIds: ['person_mira', 'person_riley'],
      },
    })
  })

  it('is populated by existing workspace index full and delta paths', async () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [taskRecord({ id: 'task_00000001', name: 'From workspace index', assignees: ['person_riley'] })], '/vault')

    await expect(ids(testReadModelDb(index), 'workspace')).resolves.toEqual(['task_00000001'])
    expect(at((await queryListRows(testReadModelDb(index), { kind: 'task', page: { limit: 20, offset: 0 } })).rows, 0).assignees).toEqual([
      { id: 'person_riley', name: 'person_riley', exists: false },
    ])

    index.indexWorkspaceDelta({ root: '/vault', deletedPaths: ['/vault/task/task_00000001.toml'] })
    await expect(ids(testReadModelDb(index), 'workspace')).resolves.toEqual([])
  })

  it('returns empty-with-error for vault-path calls until the DB registry is wired', async () => {
    resetReadModelCounters('/tmp/poutine-vault')
    const result = await queryListRows('/tmp/poutine-vault', {
      kind: 'task',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.error).toMatch(/not implemented for task/i)
    expect(getReadModelStatus('/tmp/poutine-vault').counters.fallbackAttemptCount).toBe(0)
  })

  it('returns empty-with-error instead of throwing or falling back when task schema is unavailable', async () => {
    resetReadModelCounters('/tmp/poutine-vault')
    const index = nodeTestIndex()
    index.db.run('DROP TABLE IF EXISTS "task"')

    const result = await queryListRows(testReadModelDb(index), {
      kind: 'task',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.error).toMatch(/task read-model query failed/i)
    expect(getReadModelStatus('/tmp/poutine-vault').counters.fallbackAttemptCount).toBe(0)
  })

  it('exposes query plans that use stable task indexes for filtered hot paths', async () => {
    const db = await seededTaskDb()

    const projectPlan = explainTaskListQueryFromDb(db, {
      kind: 'task',
      filters: { projectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
    }).plan.join('\n')
    // An index either way: the filter's, or (with no stats) the withArchived list-order walk
    // that needs no sort — the same choice the planner makes for an active filtered list.
    expect(projectPlan).toMatch(/SEARCH t USING (COVERING )?INDEX idx_task_(projectId|list_order_all)/)

    const assigneePlan = explainTaskListQueryFromDb(db, {
      kind: 'task',
      filters: { assigneeId: 'person_riley' },
      page: { limit: 20, offset: 0 },
    }).plan.join('\n')
    expect(assigneePlan).toMatch(/USING (COVERING )?INDEX idx_task_(assignees_personId_taskId|list_order_all)/)

    const ftsPlan = explainTaskListQueryFromDb(db, {
      kind: 'task',
      search: 'read',
      page: { limit: 20, offset: 0 },
    }).plan.join('\n')
    expect(ftsPlan).not.toMatch(/fallback/i)
    expect(ftsPlan).toMatch(/task/i)
  })

  it('includes explain output in diagnostics when requested', async () => {
    const db = await seededTaskDb()

    const result = await queryListRows(db, {
      kind: 'task',
      filters: { projectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
      explain: true,
    })

    expect(result.diagnostics?.explainPlan?.join('\n')).toMatch(/SEARCH t USING (COVERING )?INDEX idx_task_(projectId|list_order_all)/)
  })

  it('exposes the public task explain API without falling back to in-memory rows', async () => {
    const db = await seededTaskDb()

    const result = await explainReadModelQuery(db, 'task.list', {
      filters: { projectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.queryName).toBe('task.list')
    expect(result.sql).toMatch(/FROM "task" t/)
    expect(result.params).toEqual(expect.arrayContaining(['project_alpha', 20, 0]))
    expect(result.plan.join('\n')).toMatch(/SEARCH t USING (COVERING )?INDEX idx_task_(projectId|list_order_all)/)
  })

  it('returns a diagnostic explain result for vault-path calls until a DB registry exists', async () => {
    const vaultPath = '/tmp/poutine-vault'
    resetReadModelCounters(vaultPath)

    const result = await explainReadModelQuery(vaultPath, 'task.list', {
      page: { limit: 20, offset: 0 },
    })

    expect(result).toMatchObject({
      queryName: 'task.list',
      sql: '',
      params: [],
    })
    expect(result.plan.join('\n')).toMatch(/not wired to an open SQLite database/i)
    expect(getReadModelStatus(vaultPath).counters.fallbackAttemptCount).toBe(0)
  })
})

describe('note read-model list queries', () => {
  it('filters, sorts, paginates, and hydrates related preview rows from SQL', async () => {
    const db = await seededNoteDb()

    const result = await queryListRows(db, {
      kind: 'note',
      filters: { projectId: 'project_alpha', archive: 'active' },
      sort: [{ field: 'sequence', direction: 'asc' }],
      page: { limit: 1, offset: 0 },
    })

    expect(result.totalCount).toBe(2)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      id: 'note_1',
      title: 'Alpha planning note',
      excerpt: 'Alpha planning note',
      task: { id: 'task_alpha', name: 'Alpha task', exists: true },
      project: { id: 'project_alpha', name: 'Alpha Project', exists: true },
      people: [{ id: 'person_riley', name: 'Riley Tan', exists: true }],
    })
    expect(result.diagnostics).toMatchObject({ queryName: 'note.list', rowCount: 1 })
  })

  it('searches note body and filters by person/task/transcript using SQL rows', async () => {
    const db = await seededNoteDb()

    await expect(noteIds(db, { search: 'planning' })).resolves.toEqual(['note_1'])
    await expect(noteIds(db, { filters: { personId: 'person_mira' } })).resolves.toEqual(['note_2'])
    await expect(noteIds(db, { filters: { taskId: 'task_alpha' } })).resolves.toEqual(['note_1'])
    await expect(noteIds(db, { filters: { transcriptId: 'transcript_alpha' } })).resolves.toEqual(['note_2'])
    await expect(noteIds(db, { filters: { sourceId: 'source_alpha' } })).resolves.toEqual(['note_1'])
    await expect(noteIds(db, { filters: { sourcePaperId: 'paper_alpha' } })).resolves.toEqual(['note_1'])
  })

  it('searches note text through note_fts when available', async () => {
    const db = await seededNoteDb()
    await expect(noteIds(db, { search: 'planning' })).resolves.toEqual(['note_1'])
    dropFtsIndexEntry(db, 'note', 'note_1')

    await expect(noteIds(db, { search: 'planning' })).resolves.toEqual([])
  })

  it('routes generic note list queries through queryListRows', async () => {
    const db = await seededNoteDb()

    const result = queryListRows(db, {
      kind: 'note',
      search: 'review',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.map((row) => row.id)).toEqual(['note_2'])
  })

  it('hydrates note transcript preview rows from SQL', async () => {
    const db = await seededNoteDb()

    const result = await queryListRows(db, {
      kind: 'note',
      filters: { id: 'note_2', archive: 'withArchived' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows[0]).toMatchObject({
      id: 'note_2',
      transcriptId: 'transcript_alpha',
      transcript: { id: 'transcript_alpha', name: 'Alpha transcript', exists: true },
    })
  })

  it('returns empty-with-error instead of falling back when note schema is unavailable', async () => {
    resetReadModelCounters('/tmp/poutine-vault')
    const index = nodeTestIndex()
    index.db.run('DROP TABLE IF EXISTS "note"')

    const result = await queryListRows(testReadModelDb(index), {
      kind: 'note',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.error).toMatch(/note read-model query failed/i)
    expect(getReadModelStatus('/tmp/poutine-vault').counters.fallbackAttemptCount).toBe(0)
  })

  it('includes explain output for stable note filtered hot paths without falling back', async () => {
    const db = await seededNoteDb()

    const projectResult = await queryListRows(db, {
      kind: 'note',
      filters: { projectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
      explain: true,
    })
    expect(projectResult.diagnostics?.explainPlan?.join('\n')).toMatch(/SEARCH n USING (COVERING )?INDEX idx_note_(projectId|list_order_all)/)

    const personResult = await queryListRows(db, {
      kind: 'note',
      filters: { personId: 'person_riley' },
      page: { limit: 20, offset: 0 },
      explain: true,
    })
    expect(personResult.diagnostics?.explainPlan?.join('\n')).toMatch(/USING (COVERING )?INDEX idx_note_(people_personId_noteId|list_order_all)/)
  })
})

describe('project read-model list queries', () => {
  it('filters project rows by owner/member, activity, notes, and open task state in SQL', async () => {
    const db = await seededProjectDb()

    await expect(projectIds(db, { filters: { personId: 'person_member' } })).resolves.toEqual(['project_alpha'])
    await expect(projectIds(db, { filters: { hasOpenTasks: 'yes' } })).resolves.toEqual(['project_alpha'])
    await expect(projectIds(db, { filters: { hasUrgentOpenTasks: 'yes' } })).resolves.toEqual(['project_alpha'])
    await expect(projectIds(db, { filters: { hasOverdueTasks: 'yes', today: '2026-06-27' } })).resolves.toEqual(['project_alpha'])
    await expect(projectIds(db, { filters: { hasNotes: 'yes' } })).resolves.toEqual(['project_alpha'])
  })

  it('sorts projects by computed activity without materializing project objects', async () => {
    const db = await seededProjectDb()

    await expect(projectIds(db, {
      sort: [{ field: 'activity', direction: 'desc' }],
    })).resolves.toEqual(['project_alpha', 'project_beta', 'project_child'])
  })

  it('hydrates project list previews and relationship counts from SQL rows', async () => {
    const db = await seededProjectDb()

    const result = await queryListRows(db, {
      kind: 'project',
      filters: { archive: 'active' },
      sort: [{ field: 'name', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.find((row) => row.id === 'project_alpha')).toMatchObject({
      owner: { id: 'person_owner', name: 'Owner One', exists: true },
      members: [{ id: 'person_member', name: 'Member One', exists: true }],
      taskCount: 2,
      openSubtaskCount: 1,
      subprojectCount: 1,
      transcriptCount: 1,
      activityCount: 4,
    })
    expect(result.rows.find((row) => row.id === 'project_child')).toMatchObject({
      parentProject: { id: 'project_alpha', name: 'Alpha Project', exists: true },
    })
  })

  it('loads project and task lists with finite counts when a task is its own parent or two tasks point at each other', async () => {
    const db = await seededProjectDb()
    upsertReadModelRows(db, 'task', taskRecord({ id: 'task_selfparent', name: 'Self parent', projectId: 'project_alpha', parentTaskId: 'task_selfparent', status: 'open' }), 'task/task_selfparent.toml')
    upsertReadModelRows(db, 'task', taskRecord({ id: 'task_cycle_a', name: 'Cycle A', projectId: 'project_beta', parentTaskId: 'task_cycle_b', status: 'open' }), 'task/task_cycle_a.toml')
    upsertReadModelRows(db, 'task', taskRecord({ id: 'task_cycle_b', name: 'Cycle B', projectId: 'project_beta', parentTaskId: 'task_cycle_a', status: 'open' }), 'task/task_cycle_b.toml')

    const projects = await queryListRows(db, { kind: 'project', filters: { archive: 'active' }, sort: [{ field: 'name', direction: 'asc' }], page: { limit: 20, offset: 0 } })
    expect(projects.error).toBeUndefined()
    expect(projects.rows.find((row) => row.id === 'project_alpha')).toMatchObject({ openSubtaskCount: 2 })
    expect(projects.rows.find((row) => row.id === 'project_beta')).toMatchObject({ openSubtaskCount: 2 })
    const tasks = await queryListRows(db, { kind: 'task', page: { limit: 20, offset: 0 } })
    expect(tasks.error).toBeUndefined()
    expect(tasks.rows.map((row) => row.id)).toEqual(expect.arrayContaining(['task_selfparent', 'task_cycle_a', 'task_cycle_b']))
  })

  it('counts only active subprojects and gives each project its ancestor path, cycles included (A4, A9)', async () => {
    const db = await seededProjectDb()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_old_child', name: 'Old Child', parentProjectId: 'project_alpha', archived: true }), 'project/project_old_child.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_grandchild', name: 'Grandchild', parentProjectId: 'project_child' }), 'project/project_grandchild.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_loop_a', name: 'Loop A', parentProjectId: 'project_loop_b' }), 'project/project_loop_a.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_loop_b', name: 'Loop B', parentProjectId: 'project_loop_a' }), 'project/project_loop_b.toml')

    const result = await queryListRows(db, { kind: 'project', filters: { archive: 'active' }, sort: [{ field: 'name', direction: 'asc' }], page: { limit: 20, offset: 0 } })
    const row = (id: string) => result.rows.find((candidate) => candidate.id === id)
    expect(row('project_alpha')).toMatchObject({ subprojectCount: 1, ancestorPath: [] })
    expect(row('project_grandchild')).toMatchObject({ ancestorPath: ['Alpha Project', 'Child Project'] })
    expect(row('project_loop_a')).toMatchObject({ ancestorPath: ['Loop B'] })
    expect(row('project_loop_b')).toMatchObject({ ancestorPath: ['Loop A'] })
  })

  it('keeps an archived ancestor of an active project and leaves an archived leaf out', async () => {
    const db = await seededProjectDb()
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_shelf', name: 'Shelf', archived: true }), 'project/project_shelf.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_on_shelf', name: 'On Shelf', parentProjectId: 'project_shelf' }), 'project/project_on_shelf.toml')
    upsertReadModelRows(db, 'project', projectRecord({ id: 'project_old_child', name: 'Old Child', parentProjectId: 'project_alpha', archived: true }), 'project/project_old_child.toml')

    const result = await queryListRows(db, { kind: 'project', filters: { archive: 'active' }, sort: [{ field: 'name', direction: 'asc' }], page: { limit: 20, offset: 0 } })
    const ids = result.rows.map((row) => row.id)
    expect(ids).toContain('project_shelf')
    expect(ids).toContain('project_on_shelf')
    expect(ids).not.toContain('project_old_child')
    expect(result.rows.find((row) => row.id === 'project_shelf')).toMatchObject({ archived: true })
    expect(result.rows.find((row) => row.id === 'project_on_shelf')).toMatchObject({ archived: false })
  })

  it('returns empty-with-error instead of falling back when project schema is unavailable', async () => {
    resetReadModelCounters('/tmp/poutine-vault')
    const index = nodeTestIndex()
    index.db.run('DROP TABLE IF EXISTS "project"')

    const result = await queryListRows(testReadModelDb(index), {
      kind: 'project',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.error).toMatch(/project read-model query failed/i)
    expect(getReadModelStatus('/tmp/poutine-vault').counters.fallbackAttemptCount).toBe(0)
  })

  it('includes explain output for stable project filtered hot paths without falling back', async () => {
    const db = await seededProjectDb()

    const ownerResult = await queryListRows(db, {
      kind: 'project',
      filters: { ownerId: 'person_owner' },
      page: { limit: 20, offset: 0 },
      explain: true,
    })
    expect(ownerResult.diagnostics?.explainPlan?.join('\n')).toMatch(/SEARCH p USING (COVERING )?INDEX idx_project_(ownerId|list_order_all)/)

    const parentResult = await queryListRows(db, {
      kind: 'project',
      filters: { parentProjectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
      explain: true,
    })
    expect(parentResult.diagnostics?.explainPlan?.join('\n')).toMatch(/USING (COVERING )?INDEX idx_project_(parentProjectId|list_order_all)/)
  })
})

describe('person read-model list queries', () => {
  it('filters people by related SQL rows without materializing person objects', async () => {
    const db = await seededPersonDb()

    await expect(personIds(db, { filters: { hasOpenTasks: 'yes' } })).resolves.toEqual(['person_riley'])
    await expect(personIds(db, { filters: { hasUrgentOpenTasks: 'yes' } })).resolves.toEqual(['person_riley'])
    await expect(personIds(db, { filters: { hasOverdueTasks: 'yes', today: '2026-06-27' } })).resolves.toEqual(['person_riley'])
    await expect(personIds(db, { filters: { hasNotes: 'yes' } })).resolves.toEqual(['person_mira'])
    await expect(personIds(db, { filters: { projectRole: 'yes' } })).resolves.toEqual(['person_mira'])
  })

  it('hydrates people list relationship counts from SQL rows', async () => {
    const db = await seededPersonDb()

    const result = await queryListRows(db, {
      kind: 'person',
      filters: { archive: 'active' },
      sort: [{ field: 'name', direction: 'asc' }],
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows.find((row) => row.id === 'person_riley')).toMatchObject({
      taskCount: 1,
      projectCount: 0,
      transcriptCount: 1,
    })
    expect(result.rows.find((row) => row.id === 'person_mira')).toMatchObject({
      taskCount: 0,
      projectCount: 1,
      transcriptCount: 0,
    })
  })

  it('searches person names through person_fts and sorts by computed activity', async () => {
    const db = await seededPersonDb()
    await expect(personIds(db, { search: 'Riley' })).resolves.toEqual(['person_riley'])
    dropFtsIndexEntry(db, 'person', 'person_riley')
    await expect(personIds(db, { search: 'Riley' })).resolves.toEqual([])
    await expect(personIds(db, { filters: { archive: 'active' }, sort: [{ field: 'activity', direction: 'desc' }] })).resolves.toEqual(['person_mira', 'person_riley'])
  })
})

describe('transcript read-model list queries', () => {
  it('filters transcripts by project, participant, date, and linked open task state in SQL', async () => {
    const db = await seededTranscriptDb()

    await expect(transcriptIds(db, { filters: { projectId: 'project_alpha' } })).resolves.toEqual(['transcript_alpha'])
    await expect(transcriptIds(db, { filters: { participantId: 'person_riley' } })).resolves.toEqual(['transcript_alpha'])
    await expect(transcriptIds(db, { filters: { dateFrom: '2026-06-10', dateTo: '2026-06-10' } })).resolves.toEqual(['transcript_alpha'])
    await expect(transcriptIds(db, { filters: { hasOpenTasks: 'yes' } })).resolves.toEqual(['transcript_alpha'])
    await expect(transcriptIds(db, { filters: { hasUrgentOpenTasks: 'yes' } })).resolves.toEqual(['transcript_alpha'])
  })

  it('searches transcript text through transcript_fts and hydrates related preview rows', async () => {
    const db = await seededTranscriptDb()
    const search = () => queryListRows(db, {
      kind: 'transcript',
      search: 'roadmap',
      page: { limit: 20, offset: 0 },
    })
    const result = search()

    expect(result.rows).toHaveLength(1)
    dropFtsIndexEntry(db, 'transcript', 'transcript_alpha')
    expect(search().rows).toEqual([])
    expect(result.rows[0]).toMatchObject({
      id: 'transcript_alpha',
      participants: [{ id: 'person_riley', name: 'Riley Tan', exists: true }],
      project: { id: 'project_alpha', name: 'Alpha Project', exists: true },
      task: { id: 'task_alpha', name: 'Alpha task', exists: true },
    })
  })
})

describe('document read-model list queries', () => {
  it('filters sources by archive, project, and source type in SQL', async () => {
    const db = await seededDocumentDb()

    await expect(sourceIds(db, { filters: { projectId: 'project_alpha' } })).resolves.toEqual(['source_alpha'])
    await expect(sourceIds(db, { filters: { mediaType: 'pdf' } })).resolves.toEqual(['source_alpha'])
    await expect(sourceIds(db, { filters: { archive: 'archived' } })).resolves.toEqual(['source_archived'])
  })

  it('searches source fields and readable text through source_fts and hydrates project preview rows', async () => {
    const db = await seededDocumentDb()
    db.run('UPDATE "source" SET "name" = ?, "uri" = ?, "canonicalUri" = ?, "originalFileName" = ? WHERE "id" = ?', ['Hidden', 'hidden:', 'hidden:', 'hidden.pdf', 'source_alpha'])

    const result = await queryListRows(db, {
      kind: 'source',
      search: 'roadmap',
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      id: 'source_alpha',
      title: 'Hidden',
      project: { id: 'project_alpha', name: 'Alpha Project', exists: true },
    })
  })
})

describe('paper read-model list queries', () => {
  it('filters papers by project, participant, date, and linked open task state in SQL', async () => {
    const db = await seededPaperDb()

    await expect(paperIds(db, { filters: { projectId: 'project_alpha' } })).resolves.toEqual(['paper_alpha'])
    await expect(paperIds(db, { filters: { participantId: 'person_riley' } })).resolves.toEqual(['paper_alpha'])
    await expect(paperIds(db, { filters: { dateFrom: '2026-06-10', dateTo: '2026-06-10' } })).resolves.toEqual(['paper_alpha'])
    await expect(paperIds(db, { filters: { hasOpenTasks: 'yes' } })).resolves.toEqual(['paper_alpha'])
    await expect(paperIds(db, { filters: { hasUrgentOpenTasks: 'yes' } })).resolves.toEqual(['paper_alpha'])
  })

  it('searches paper names through paper_fts and hydrates related preview rows', async () => {
    const db = await seededPaperDb()
    const search = () => queryListRows(db, {
      kind: 'paper',
      search: 'roadmap',
      page: { limit: 20, offset: 0 },
    })
    const result = search()

    expect(result.rows).toHaveLength(1)
    dropFtsIndexEntry(db, 'paper', 'paper_alpha')
    expect(search().rows).toEqual([])
    expect(result.rows[0]).toMatchObject({
      id: 'paper_alpha',
      participants: [{ id: 'person_riley', name: 'Riley Tan', exists: true }],
      project: { id: 'project_alpha', name: 'Alpha Project', exists: true },
      task: { id: 'task_alpha', name: 'Alpha task', exists: true },
    })
  })

  it('uses Untitled instead of the paper id for unnamed paper list rows', async () => {
    const db = await seededPaperDb()
    upsertReadModelRows(db, 'paper', paperRecord({ id: 'paper_untitled', name: '', date: '2026-06-12' }), 'paper/paper_untitled.toml')

    const result = await queryListRows(db, {
      kind: 'paper',
      filters: { id: 'paper_untitled' },
      page: { limit: 20, offset: 0 },
    })

    expect(result.rows[0]).toMatchObject({
      id: 'paper_untitled',
      name: '',
      title: `${formatLocalDate('2026-06-12', 'compactWeekdayDate')} · Untitled`,
    })
  })
})

describe('chat read-model list queries', () => {
  it('filters chats by archive and project and searches metadata text in SQL', async () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [
      {
        remoteId: 'chat_260627_120000_0a0a',
        title: 'Alpha Chat',
        updatedAt: '2026-06-27T12:00:00.000Z',
        messageText: 'discuss launch plan',
        path: '/vault/chat/chat_260627_120000_0a0a.json',
        context: { projectId: 'project_alpha' },
        messageCount: 2,
      },
      {
        remoteId: 'chat_260627_130000_0a0a',
        title: 'Archived Chat',
        updatedAt: '2026-06-27T13:00:00.000Z',
        messageText: 'launch archive',
        path: '/vault/chat/chat_260627_130000_0a0a.json',
        archived: true,
        messageCount: 1,
      },
    ], [], '/vault')

    const active = await queryListRows(testReadModelDb(index), {
      kind: 'chat',
      search: 'launch',
      filters: { archive: 'active', projectId: 'project_alpha' },
      page: { limit: 20, offset: 0 },
    })
    expect(active.rows).toEqual([expect.objectContaining({
      id: 'chat_260627_120000_0a0a',
      title: 'Alpha Chat',
      projectId: 'project_alpha',
      messageText: 'discuss launch plan',
      messageCount: 2,
    })])

    const archived = await queryListRows(testReadModelDb(index), {
      kind: 'chat',
      search: 'launch',
      filters: { archive: 'archived' },
      page: { limit: 20, offset: 0 },
    })
    expect(archived.rows.map((row) => row.id)).toEqual(['chat_260627_130000_0a0a'])
  })

  // The chat list's "No Project" filter is SQL over the whole vault, not a filter of a page.
  it('filters chats with no project in SQL', async () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [
      { remoteId: 'chat_260627_120000_0a0a', title: 'Alpha Chat', updatedAt: '2026-06-27T12:00:00.000Z', path: '/vault/chat/chat_260627_120000_0a0a.json', context: { projectId: 'project_alpha' }, messageCount: 1 },
      { remoteId: 'chat_260627_110000_0a0a', title: 'Loose Chat', updatedAt: '2026-06-27T11:00:00.000Z', path: '/vault/chat/chat_260627_110000_0a0a.json', messageCount: 1 },
    ], [], '/vault')

    const none = await queryListRows(testReadModelDb(index), { kind: 'chat', filters: { archive: 'active', projectId: chatNoProjectFilterValue }, page: { limit: 20, offset: 0 } })
    const alpha = await queryListRows(testReadModelDb(index), { kind: 'chat', filters: { archive: 'active', projectId: 'project_alpha' }, page: { limit: 20, offset: 0 } })

    expect(none.rows.map((row) => row.id)).toEqual(['chat_260627_110000_0a0a'])
    expect(alpha.rows.map((row) => row.id)).toEqual(['chat_260627_120000_0a0a'])
  })
})

describe('read-model global search queries', () => {
  it('searches migrated task and note rows without legacy search sources', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_global',
      name: 'Global launch task',
      updatedAt: '2026-06-27T11:00:00.000Z',
    }), 'task/task_global.toml')
    upsertReadModelRows(db, 'note', noteRecord({
      id: 'note_global',
      body: 'Global launch note',
      updatedAt: '2026-06-27T12:00:00.000Z',
    }), 'note/note_global.md')
    db.run('DROP TABLE IF EXISTS "search_documents"')

    const rows = queryGlobalSearchRowsFromDb(db, 'launch', {
      kinds: ['task', 'note'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual(['note:note_global', 'task:task_global'])
  })

  it('paginates migrated global task and note rows after merged sorting', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_page',
      name: 'Paged global task',
      updatedAt: '2026-06-27T11:00:00.000Z',
    }), 'task/task_page.toml')
    upsertReadModelRows(db, 'note', noteRecord({
      id: 'note_page',
      body: 'Paged global note',
      updatedAt: '2026-06-27T12:00:00.000Z',
    }), 'note/note_page.md')

    const rows = queryGlobalSearchRowsFromDb(db, 'paged', {
      kinds: ['task', 'note'],
      sort: 'updated',
      direction: 'desc',
      limit: 1,
      offset: 1,
    })

    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual(['task:task_page'])
  })

  it('includes migrated person rows in SQL-only global search results', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'person', personRecord({
      id: 'person_global',
      firstName: 'Global',
      lastName: 'Person',
      updatedAt: '2026-06-27T13:00:00.000Z',
    }), 'person/person_global.toml')

    const rows = queryGlobalSearchRowsFromDb(db, 'global', {
      kinds: ['person'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows).toEqual([expect.objectContaining({
      kind: 'person',
      id: 'person_global',
      title: 'Global Person',
    })])
  })

  it('includes migrated transcript rows in SQL-only global search results', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'transcript', transcriptRecord({
      id: 'transcript_global',
      name: 'Global transcript',
      date: '2026-06-27',
      transcript: 'Discussed launch notes',
      updatedAt: '2026-06-27T13:00:00.000Z',
    }), 'transcript/transcript_global.toml')

    const rows = queryGlobalSearchRowsFromDb(db, 'launch', {
      kinds: ['transcript'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows).toEqual([expect.objectContaining({
      kind: 'transcript',
      id: 'transcript_global',
      title: 'Global transcript',
      meta: '2026-06-27',
    })])
  })

  it('global search rows carry vault-relative paths and meta, never the absolute root', async () => {
    const index = nodeTestIndex()
    const root = '/private/var/folders/xy/T/poutine-e2e-AbC123/vault'
    index.indexWorkspaceDelta({
      root,
      objects: [
        { id: 'report_22cft97z', title: '', body: '', status: '', routineId: '', createdAt: '2026-06-27T13:00:00.000Z', updatedAt: '2026-06-27T13:00:00.000Z' } as never,
        transcriptRecord({ id: 'transcript_nodate', name: 'Undated', date: '', updatedAt: '2026-06-27T12:00:00.000Z' }),
        transcriptRecord({ id: 'transcript_dated', name: 'Dated', date: '2026-06-27', updatedAt: '2026-06-27T11:00:00.000Z' }),
      ],
    })

    const rows = queryGlobalSearchRowsFromDb(testReadModelDb(index), '', { kinds: ['report', 'transcript'], sort: 'updated', direction: 'desc', limit: 10 })

    expect(rows.map((row) => [row.id, row.meta, row.path])).toEqual([
      ['report_22cft97z', 'report/report_22cft97z.md', 'report/report_22cft97z.md'],
      ['transcript_nodate', 'transcript/transcript_nodate.toml', 'transcript/transcript_nodate.toml'],
      ['transcript_dated', '2026-06-27', 'transcript/transcript_dated.toml'],
    ])
  })

  // Y14: the meta path is built only by objectRelativePath, which validates the id first; an id
  // that is not a valid id of its kind never becomes a path.
  it.each([
    ['report', 'report_x/../../../etc/passwd'],
    ['report', 'note_22cft97z'],
    ['transcript', 'transcript_Bad Id'],
  ] as const)('a %s row with the invalid id %s gets no meta path', async (kind, id) => {
    const db = testReadModelDb(nodeTestIndex())
    installReadModelSchema(db)
    const record = kind === 'report'
      ? { id, title: 'Invalid', body: '', status: '', routineId: '', createdAt: '2026-06-27T13:00:00.000Z', updatedAt: '2026-06-27T13:00:00.000Z' } as never
      : transcriptRecord({ id, name: 'Invalid', date: '', updatedAt: '2026-06-27T12:00:00.000Z' })
    upsertReadModelRows(db, kind, record, `${kind}/x.md`)

    const rows = queryGlobalSearchRowsFromDb(db, '', { kinds: [kind], sort: 'updated', direction: 'desc', limit: 10 })

    expect(rows.map((row) => [row.id, row.meta])).toEqual([[id, '']])
  })

  it('includes migrated document rows in SQL-only global search results', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'source', sourceRecord({
      id: 'source_global',
      name: 'Global document',
      readableText: 'Launch reference material',
      updatedAt: '2026-06-27T13:00:00.000Z',
    }), 'source/source_global.toml')

    const rows = queryGlobalSearchRowsFromDb(db, 'launch', {
      kinds: ['source'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows).toEqual([expect.objectContaining({
      kind: 'source',
      id: 'source_global',
      title: 'Global document',
    })])
  })

  it('includes migrated paper rows in SQL-only global search results', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'paper', paperRecord({
      id: 'paper_global',
      name: 'Global paper',
      updatedAt: '2026-06-27T13:00:00.000Z',
    }), 'paper/paper_global.toml')

    const rows = queryGlobalSearchRowsFromDb(db, 'global', {
      kinds: ['paper'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows).toEqual([expect.objectContaining({
      kind: 'paper',
      id: 'paper_global',
      title: 'Global paper',
    })])
  })

  it('includes migrated chat rows in SQL-only global search results', async () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [{
      remoteId: 'chat_260627_140000_0a0a',
      title: 'Global chat',
      updatedAt: '2026-06-27T14:00:00.000Z',
      messageText: 'Launch conversation',
      path: '/vault/chat/chat_260627_140000_0a0a.json',
    }], [], '/vault')

    const rows = queryGlobalSearchRowsFromDb(testReadModelDb(index), 'launch', {
      kinds: ['chat'],
      sort: 'updated',
      direction: 'desc',
      limit: 10,
    })

    expect(rows).toEqual([expect.objectContaining({
      kind: 'chat',
      id: 'chat_260627_140000_0a0a',
      title: 'Global chat',
      meta: 'launch conversation',
    })])
  })

  it('searches related names in migrated global search without copied related labels', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    upsertReadModelRows(db, 'project', projectRecord({
      id: 'project_related_global',
      name: 'Related Alpha',
    }), 'project/project_related_global.toml')
    upsertReadModelRows(db, 'person', personRecord({
      id: 'person_related_global',
      firstName: 'Related',
      lastName: 'Person',
    }), 'person/person_related_global.toml')
    upsertReadModelRows(db, 'task', taskRecord({
      id: 'task_related_global',
      name: 'Unmatched task title',
      projectId: 'project_related_global',
      assignees: ['person_related_global'],
    }), 'task/task_related_global.toml')
    upsertReadModelRows(db, 'note', noteRecord({
      id: 'note_related_global',
      body: 'Unmatched note body',
      taskId: 'task_related_global',
      projectId: 'project_related_global',
      people: ['person_related_global'],
    }), 'note/note_related_global.md')
    index.indexWorkspace([], [{
      remoteId: 'chat_related_global',
      title: 'Unmatched chat title',
      updatedAt: '2026-06-27T14:00:00.000Z',
      messageText: 'unmatched chat body',
      projectId: 'project_related_global',
      path: '/vault/chat/chat_related_global.json',
    }], [], '/vault')

    const alphaMatches = queryGlobalSearchRowsFromDb(db, 'alpha', {
      kinds: ['task', 'note', 'chat'],
      sort: 'updated',
      direction: 'asc',
      limit: 10,
    }).map((row) => `${row.kind}:${row.id}`)
    expect(alphaMatches).toEqual(expect.arrayContaining([
      'task:task_related_global',
      'note:note_related_global',
      'chat:chat_related_global',
    ]))
    expect(alphaMatches).toHaveLength(3)

    const personMatches = queryGlobalSearchRowsFromDb(db, 'person', {
      kinds: ['task', 'note'],
      sort: 'updated',
      direction: 'asc',
      limit: 10,
    }).map((row) => `${row.kind}:${row.id}`)
    expect(personMatches).toEqual(expect.arrayContaining([
      'task:task_related_global',
      'note:note_related_global',
    ]))
    expect(personMatches).toHaveLength(2)

    expect(queryGlobalSearchRowsFromDb(db, 'unmatched task', {
      kinds: ['note'],
      sort: 'updated',
      direction: 'asc',
      limit: 10,
    }).map((row) => `${row.kind}:${row.id}`)).toEqual(['note:note_related_global'])
  })
})

describe('queryAggregateRollup (SQL COUNT/SUM/GROUP BY — no broad row fetch, U4)', () => {
  it('counts and sums the full filtered result, not a single page of it', async () => {
    const db = await seededManyTasksDb(25, (index) => (index % 5 === 0 ? 'done' : 'open'))
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }

    expect(queryAggregateRollup(db, input, { op: 'count' })).toEqual({ op: 'count', value: 25 })
    // sequence is a real numeric column: sum of 0..24 = 300.
    expect(queryAggregateRollup(db, input, { op: 'sum', field: 'sequence' })).toEqual({ op: 'sum', field: 'sequence', value: 300, skipped: 0 })
  })

  it('groups by a real column with correct counts, values, and descending order — over every matching row', async () => {
    const db = await seededManyTasksDb(25, (index) => (index % 5 === 0 ? 'done' : 'open'))
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }

    expect(queryAggregateRollup(db, input, { op: 'group-by', field: 'status' })).toEqual({
      op: 'group-by',
      field: 'status',
      groups: [
        { key: 'open', count: 20, value: 20 },
        { key: 'done', count: 5, value: 5 },
      ],
      otherCount: 0,
      otherValue: 0,
    })
  })

  it('sums a computed per-row expression (openSubtaskCount) inside the group-by, not just real columns', async () => {
    const db = await seededReadModelDb((sqlDb) => {
      upsertReadModelRows(sqlDb, 'task', taskRecord({ id: 'task_parent_a', status: 'open' }), 'task/task_parent_a.toml')
      upsertReadModelRows(sqlDb, 'task', taskRecord({ id: 'task_child_a1', status: 'open', parentTaskId: 'task_parent_a' }), 'task/task_child_a1.toml')
      upsertReadModelRows(sqlDb, 'task', taskRecord({ id: 'task_child_a2', status: 'done', parentTaskId: 'task_parent_a' }), 'task/task_child_a2.toml')
      upsertReadModelRows(sqlDb, 'task', taskRecord({ id: 'task_parent_b', status: 'done' }), 'task/task_parent_b.toml')
      upsertReadModelRows(sqlDb, 'task', taskRecord({ id: 'task_child_b1', status: 'open', parentTaskId: 'task_parent_b' }), 'task/task_child_b1.toml')
    })
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }

    // open group: task_parent_a (openSubtaskCount 1, its child a1 is open), task_child_a1 (0), task_child_b1 (0) → sum 1.
    // done group: task_child_a2 (0), task_parent_b (openSubtaskCount 1, its child b1 is open) → sum 1.
    // Values tie at 1, so the SQL's "ORDER BY value DESC, key ASC" breaks the tie alphabetically ("done" < "open").
    expect(queryAggregateRollup(db, input, { op: 'group-by', field: 'status', sum: 'openSubtaskCount' })).toEqual({
      op: 'group-by',
      field: 'status',
      sum: 'openSubtaskCount',
      groups: [
        { key: 'done', count: 2, value: 1 },
        { key: 'open', count: 3, value: 1 },
      ],
      otherCount: 0,
      otherValue: 0,
    })
  })

  it('caps a large group-by to the head groups plus one "Other" bucket, computed from a second aggregate query — never from fetched rows', async () => {
    // 50 distinct status values (one task each) — far more than the cap.
    const db = await seededManyTasksDb(50, (index) => `status-${String(index).padStart(2, '0')}`)
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }

    const result = queryAggregateRollup(db, input, { op: 'group-by', field: 'status' }, 20)
    if (result.op !== 'group-by') throw new Error('expected a group-by result')
    expect(result.groups).toHaveLength(19)
    // Every group here has value 1 (one task per distinct status); ties break by key ascending.
    expect(result.groups.map((group) => group.key)).toEqual(
      Array.from({ length: 19 }, (_, index) => `status-${String(index).padStart(2, '0')}`),
    )
    expect(result.otherCount).toBe(31)
    expect(result.otherValue).toBe(31)
  })

  it('never builds SQL from an unrecognized field — returns a zeroed result instead', async () => {
    const db = await seededTaskDb()
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }

    expect(queryAggregateRollup(db, input, { op: 'sum', field: 'DROP TABLE task' })).toEqual({ op: 'sum', field: 'DROP TABLE task', value: 0, skipped: 0 })
    expect(queryAggregateRollup(db, input, { op: 'group-by', field: 'nope' })).toEqual({ op: 'group-by', field: 'nope', groups: [], otherCount: 0, otherValue: 0 })
    // The table must still be intact — a real query still works afterwards (seededTaskDb has 3 tasks, one archived).
    expect(queryAggregateRollup(db, input, { op: 'count' })).toEqual({ op: 'count', value: 2 })
  })

  it('does not report a failed count as zero', async () => {
    const db = await seededTaskDb()
    const broken = {
      ...db,
      conn: new Proxy(db.conn, {
        get(target, prop, receiver) {
          if (prop === 'get' || prop === 'all') return () => { throw new Error('index is corrupt') }
          return Reflect.get(target, prop, receiver)
        },
      }),
    }
    const input: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }
    expect(() => queryAggregateRollup(broken, input, { op: 'count' })).toThrow(/index is corrupt/)
  })

  it('respects the same filters as the paged list query (archive/status), not the whole table', async () => {
    const db = await seededTaskDb()
    const activeOnly: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'active' }, page: { limit: 5, offset: 0 } }
    const withArchived: ListQueryInput<'task'> = { kind: 'task', filters: { archive: 'withArchived' }, page: { limit: 5, offset: 0 } }

    // seededTaskDb has one archived task (task_3) among its three tasks.
    expect(queryAggregateRollup(db, activeOnly, { op: 'count' })).toEqual({ op: 'count', value: 2 })
    expect(queryAggregateRollup(db, withArchived, { op: 'count' })).toEqual({ op: 'count', value: 3 })
  })
})

describe('task due filters without an explicit today', () => {
  afterEach(() => {
    vi.useRealTimers()
    setTimeZoneForTests(null)
  })

  it('use the local calendar day, not the UTC day, late in a US evening', async () => {
    setTimeZoneForTests('America/Los_Angeles')
    vi.useFakeTimers({ toFake: ['Date'] })
    // 2026-10-12 21:30 Pacific; the UTC day is already 2026-10-13.
    vi.setSystemTime(new Date('2026-10-13T04:30:00.000Z'))
    const db = await seededReadModelDb((seed) => {
      upsertReadModelRows(seed, 'task', taskRecord({ id: 'task_yesterday', name: 'Yesterday', dueDate: '2026-10-11', sequence: 1 }), 'task/task_yesterday.toml')
      upsertReadModelRows(seed, 'task', taskRecord({ id: 'task_today', name: 'Today', dueDate: '2026-10-12', sequence: 2 }), 'task/task_today.toml')
      upsertReadModelRows(seed, 'task', taskRecord({ id: 'task_tomorrow', name: 'Tomorrow', dueDate: '2026-10-13', sequence: 3 }), 'task/task_tomorrow.toml')
    })
    const ids = (filters: ListQueryInput<'task'>['filters']) => queryListRows(db, {
      kind: 'task', filters, sort: [{ field: 'sequence', direction: 'asc' }], page: { limit: 20, offset: 0 },
    }).rows.map((row) => row.id)

    expect(ids({ due: 'today' })).toEqual(['task_today'])
    expect(ids({ due: 'overdue' })).toEqual(['task_yesterday'])
    expect(ids({ due: 'upcoming' })).toEqual(['task_today', 'task_tomorrow'])
    expect(ids({ mode: 'today' })).toEqual(['task_yesterday', 'task_today'])
    expect(ids({ mode: 'next' })).toEqual(['task_tomorrow'])
  })
})

async function seededManyTasksDb(count: number, statusFor: (index: number) => string) {
  return seededReadModelDb((db) => {
    for (let index = 0; index < count; index += 1) {
      upsertReadModelRows(db, 'task', taskRecord({
        id: `task_many_${index}`,
        // The read-model column is a plain TEXT field; the object schema's
        // TaskStatus union doesn't cover the synthetic multi-group values
        // used to exercise the aggregate's group-count cap below.
        status: statusFor(index) as never,
        sequence: index,
      }), `task/task_many_${index}.toml`)
    }
  })
}

async function ids(db: TestReadModelDb, search: string, input: Partial<Pick<ListQueryInput<'task'>, 'filters'>> = {}) {
  return queryIds(db, {
    kind: 'task',
    search,
    filters: input.filters,
    sort: [{ field: 'sequence', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function seededTaskDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Alpha Project' }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_beta', name: 'Beta Project' }), 'project/project_beta.toml')
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley', firstName: 'Riley', lastName: 'Tan' }), 'person/person_riley.toml')
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_mira', firstName: 'Mira', lastName: 'Singh' }), 'person/person_mira.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_1',
    name: 'Write SQL read model',
    assignees: ['person_riley'],
    projectId: 'project_alpha',
    sourceId: 'source_alpha',
    sourcePaperId: 'paper_alpha',
    dueDate: '2026-07-01',
    sequence: 1,
  }), 'task/task_1.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_2',
    name: 'Review plan',
    assignees: ['person_mira'],
    projectId: 'project_alpha',
    dueDate: '2026-07-02',
    sequence: 2,
  }), 'task/task_2.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_3',
    name: 'Archive old notes',
    assignees: [],
    projectId: 'project_beta',
    dueDate: '2026-07-03',
    sequence: 3,
    archived: true,
  }), 'task/task_3.toml')
  })
}

async function seededNoteDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Alpha Project' }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley', firstName: 'Riley', lastName: 'Tan' }), 'person/person_riley.toml')
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_mira', firstName: 'Mira', lastName: 'Singh' }), 'person/person_mira.toml')
  upsertReadModelRows(db, 'task', taskRecord({ id: 'task_alpha', name: 'Alpha task', projectId: 'project_alpha' }), 'task/task_alpha.toml')
  upsertReadModelRows(db, 'transcript', transcriptRecord({ id: 'transcript_alpha', name: 'Alpha transcript' }), 'transcript/transcript_alpha.toml')
  upsertReadModelRows(db, 'note', noteRecord({
    id: 'note_1',
    body: 'Alpha planning note',
    people: ['person_riley'],
    projectId: 'project_alpha',
    taskId: 'task_alpha',
    sourceId: 'source_alpha',
    sourcePaperId: 'paper_alpha',
    sequence: 1,
  }), 'note/note_1.md')
  upsertReadModelRows(db, 'note', noteRecord({
    id: 'note_2',
    body: 'Review followup',
    people: ['person_mira'],
    projectId: 'project_alpha',
    transcriptId: 'transcript_alpha',
    sequence: 2,
  }), 'note/note_2.md')
  upsertReadModelRows(db, 'note', noteRecord({
    id: 'note_3',
    body: 'Archived material',
    people: [],
    sequence: 3,
    archived: true,
  }), 'note/note_3.md')
  })
}

async function seededProjectDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_owner', firstName: 'Owner', lastName: 'One' }), 'person/person_owner.toml')
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_member', firstName: 'Member', lastName: 'One' }), 'person/person_member.toml')
  upsertReadModelRows(db, 'project', projectRecord({
    id: 'project_alpha',
    name: 'Alpha Project',
    ownerId: 'person_owner',
    members: ['person_member'],
  }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'project', projectRecord({
    id: 'project_beta',
    name: 'Beta Project',
    members: ['person_other'],
  }), 'project/project_beta.toml')
  upsertReadModelRows(db, 'project', projectRecord({
    id: 'project_child',
    name: 'Child Project',
    parentProjectId: 'project_alpha',
  }), 'project/project_child.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_open',
    name: 'Open task',
    projectId: 'project_alpha',
    status: 'open',
    urgent: true,
    dueDate: '2026-06-20',
  }), 'task/task_open.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_child',
    name: 'Open child task',
    projectId: 'project_alpha',
    parentTaskId: 'task_open',
    status: 'open',
  }), 'task/task_child.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_done',
    name: 'Done task',
    projectId: 'project_beta',
    status: 'done',
    urgent: true,
    dueDate: '2026-06-20',
  }), 'task/task_done.toml')
  upsertReadModelRows(db, 'note', noteRecord({
    id: 'note_alpha',
    body: 'Alpha note',
    projectId: 'project_alpha',
  }), 'note/note_alpha.md')
  upsertReadModelRows(db, 'transcript', transcriptRecord({
    id: 'transcript_alpha',
    name: 'Alpha transcript',
    projectId: 'project_alpha',
  }), 'transcript/transcript_alpha.toml')
  })
}

async function seededPersonDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'person', personRecord({
    id: 'person_riley',
    firstName: 'Riley',
    lastName: 'Tan',
  }), 'person/person_riley.toml')
  upsertReadModelRows(db, 'person', personRecord({
    id: 'person_mira',
    firstName: 'Mira',
    lastName: 'Singh',
  }), 'person/person_mira.toml')
  upsertReadModelRows(db, 'person', personRecord({
    id: 'person_archived',
    firstName: 'Archived',
    lastName: 'Person',
    archived: true,
  }), 'person/person_archived.toml')
  upsertReadModelRows(db, 'project', projectRecord({
    id: 'project_mira',
    ownerId: 'person_mira',
    members: ['person_mira'],
  }), 'project/project_mira.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_riley_open',
    assignees: ['person_riley'],
    urgent: true,
    dueDate: '2026-06-20',
  }), 'task/task_riley_open.toml')
  upsertReadModelRows(db, 'task', taskRecord({
    id: 'task_mira_done',
    assignees: ['person_mira'],
    status: 'done',
  }), 'task/task_mira_done.toml')
  upsertReadModelRows(db, 'note', noteRecord({
    id: 'note_mira',
    people: ['person_mira'],
  }), 'note/note_mira.md')
  upsertReadModelRows(db, 'transcript', transcriptRecord({
    id: 'transcript_riley',
    participants: ['person_riley'],
  }), 'transcript/transcript_riley.toml')
  })
}

async function seededTranscriptDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley', firstName: 'Riley', lastName: 'Tan' }), 'person/person_riley.toml')
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Alpha Project' }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'task', taskRecord({ id: 'task_alpha', name: 'Alpha task', transcriptId: 'transcript_alpha', urgent: true }), 'task/task_alpha.toml')
  upsertReadModelRows(db, 'transcript', transcriptRecord({
    id: 'transcript_alpha',
    name: 'Roadmap transcript',
    date: '2026-06-10',
    participants: ['person_riley'],
    projectId: 'project_alpha',
    taskId: 'task_alpha',
    transcript: 'Roadmap discussion',
  }), 'transcript/transcript_alpha.toml')
  upsertReadModelRows(db, 'transcript', transcriptRecord({
    id: 'transcript_beta',
    name: 'Beta transcript',
    date: '2026-06-11',
    participants: [],
    transcript: 'Unrelated discussion',
  }), 'transcript/transcript_beta.toml')
  })
}

async function seededDocumentDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Alpha Project' }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'source', sourceRecord({
    id: 'source_alpha',
    name: 'Roadmap document',
    mediaType: 'pdf',
    uri: 'https://example.test/roadmap.pdf',
    canonicalUri: 'https://example.test/roadmap.pdf',
    originalFileName: 'roadmap.pdf',
    projectId: 'project_alpha',
    readableText: 'Roadmap reference material',
  }), 'source/source_alpha.toml')
  upsertReadModelRows(db, 'source', sourceRecord({
    id: 'source_archived',
    name: 'Archived document',
    mediaType: 'web',
    uri: 'https://example.test/archived',
    archived: true,
  }), 'source/source_archived.toml')
  })
}

async function seededPaperDb() {
  return seededReadModelDb((db) => {
  upsertReadModelRows(db, 'person', personRecord({ id: 'person_riley', firstName: 'Riley', lastName: 'Tan' }), 'person/person_riley.toml')
  upsertReadModelRows(db, 'project', projectRecord({ id: 'project_alpha', name: 'Alpha Project' }), 'project/project_alpha.toml')
  upsertReadModelRows(db, 'task', taskRecord({ id: 'task_alpha', name: 'Alpha task', sourcePaperId: 'paper_alpha', urgent: true }), 'task/task_alpha.toml')
  upsertReadModelRows(db, 'paper', paperRecord({
    id: 'paper_alpha',
    name: 'Roadmap paper',
    date: '2026-06-10',
    participants: ['person_riley'],
    projectId: 'project_alpha',
    taskId: 'task_alpha',
  }), 'paper/paper_alpha.toml')
  upsertReadModelRows(db, 'paper', paperRecord({
    id: 'paper_beta',
    name: 'Beta paper',
    date: '2026-06-11',
    participants: [],
  }), 'paper/paper_beta.toml')
  })
}

async function seededChatDb() {
  const index = nodeTestIndex()
  index.indexWorkspace([], [
    {
      remoteId: 'chat_260627_120000_0a0a',
      title: 'Alpha Chat',
      updatedAt: '2026-06-27T12:00:00.000Z',
      messageText: 'discuss launch plan',
      path: '/vault/chat/chat_260627_120000_0a0a.json',
      context: { projectId: 'project_alpha' },
      messageCount: 2,
    },
  ], [], '/vault')
  return testReadModelDb(index)
}

async function seededReadModelDb(seed: (db: TestReadModelDb) => void) {
  const index = nodeTestIndex()
  const db = testReadModelDb(index)
  installReadModelSchema(db)
  seed(db)
  return db
}

async function noteIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'note'>, 'search' | 'filters'>>) {
  return queryIds(db, {
    kind: 'note',
    search: input.search,
    filters: input.filters,
    sort: [{ field: 'sequence', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function projectIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'project'>, 'search' | 'filters' | 'sort'>>) {
  return queryIds(db, {
    kind: 'project',
    search: input.search,
    filters: input.filters,
    sort: input.sort ?? [{ field: 'name', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function personIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'person'>, 'search' | 'filters' | 'sort'>>) {
  return queryIds(db, {
    kind: 'person',
    search: input.search,
    filters: input.filters,
    sort: input.sort ?? [{ field: 'name', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function transcriptIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'transcript'>, 'search' | 'filters' | 'sort'>>) {
  return queryIds(db, {
    kind: 'transcript',
    search: input.search,
    filters: input.filters,
    sort: input.sort ?? [{ field: 'date', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function sourceIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'source'>, 'search' | 'filters' | 'sort'>>) {
  return queryIds(db, {
    kind: 'source',
    search: input.search,
    filters: input.filters,
    sort: input.sort ?? [{ field: 'updatedAt', direction: 'desc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function paperIds(db: TestReadModelDb, input: Partial<Pick<ListQueryInput<'paper'>, 'search' | 'filters' | 'sort'>>) {
  return queryIds(db, {
    kind: 'paper',
    search: input.search,
    filters: input.filters,
    sort: input.sort ?? [{ field: 'date', direction: 'asc' }],
    page: { limit: 20, offset: 0 },
  })
}

async function queryIds<K extends ReadModelListKind>(db: TestReadModelDb, input: ListQueryInput<K>) {
  const result = await queryListRows(db, input)
  if (result.error) throw new Error(result.error)
  return result.rows.map((row) => row.id)
}
