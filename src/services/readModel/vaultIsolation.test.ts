import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { TeamRecord, WorkspaceObject } from '../../domain/types'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, recordingConnection, testReadModelDb } from '../../test/readModelTestDb'
import type { VaultChatMetadata } from '../chatVault'
import type { PoutineIndex } from '../sqliteIndex'
import { readModelKindConfigs } from './config'
import { listSqlExtensionForKind } from './listSqlExtensions'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import { readModelSortableColumnNames } from './schema'
import type { SqlConnection } from './sqlConnection'
import type { ListQueryInput, ListQueryResult, ReadModelListKind, ReadModelListRow } from './types'
import { queryListRows, queryGlobalSearchRowsFromDb } from './queries'
import { readModelOps, runReadModelOp, type ReadModelOpArgs, type ReadModelOpName, type ReadModelOpResult } from './client/ops'
import { readModelDb } from './vaultScope'
import { queryFileLinkers } from './fileLinks'
import { at } from '../../test/at';

// One device index holds every vault's rows (READ-4: vault scoping). Object ids are not unique
// across vaults (a copied vault keeps its ids), so these tests index two vaults with the SAME
// ids into one connection and check that nothing read in one vault comes from the other.

function vaultObjects(label: string): WorkspaceObject[] {
  return [
    personRecordFixture({ id: 'person_riley', firstName: 'Riley', lastName: label === 'A' ? 'Chen' : 'Diaz', emails: [`riley@${label.toLowerCase()}.test`] }),
    projectRecordFixture({ id: 'project_alpha', name: `Alpha ${label}`, ownerId: 'person_riley', members: ['person_riley'] }),
    taskRecordFixture({ id: 'task_shared', name: `Shared ${label} task`, assignees: ['person_riley'], projectId: 'project_alpha', assigneeTeams: ['team_core'] }),
    taskRecordFixture({ id: 'task_child', name: `Child ${label}`, parentTaskId: 'task_shared', projectId: 'project_alpha' }),
    noteRecordFixture({ id: 'note_shared', body: `Note ${label} [link](poutine://object/task_shared)`, people: ['person_riley'], projectId: 'project_alpha' }),
    createBlankObjectRecord('team', { id: 'team_core', name: `Core ${label}`, members: ['person_riley'] } as Partial<TeamRecord>),
  ]
}

function chatsFor(label: string): VaultChatMetadata[] {
  return [{ remoteId: 'chat_260601_120000_0a0a', title: `Chat ${label}`, updatedAt: '2026-06-01T12:00:00.000Z', messageText: `talk ${label}`, path: `/vaults/${label}/chat/chat_260601_120000_0a0a.json`, messageCount: 1 }]
}

function twoVaults(conn: SqlConnection = openNodeSqliteConnection()) {
  const a = nodeTestIndex({ conn, vaultId: 'vault_a' })
  const b = nodeTestIndex({ conn, vaultId: 'vault_b' })
  a.indexWorkspace([], chatsFor('A'), vaultObjects('A'), '/vaults/A')
  b.indexWorkspace([], chatsFor('B'), vaultObjects('B'), '/vaults/B')
  return { a, b }
}

const page = { limit: 50, offset: 0 }

/** Runs one read-model operation against `index`'s vault (the owner side of every transport). */
function read<N extends ReadModelOpName>(index: PoutineIndex, op: N, args: ReadModelOpArgs<N>): ReadModelOpResult<N> {
  return runReadModelOp(op, readModelDb(index.db, index.vaultId), args)
}

function listRows<K extends ReadModelListKind>(index: PoutineIndex, input: ListQueryInput<K>) {
  return read(index, 'listRows', { input }) as ListQueryResult<ReadModelListRow<K>>
}

function titles(index: PoutineIndex, kind: ReadModelListKind, input: Partial<ListQueryInput<ReadModelListKind>> = {}) {
  return listRows(index, { kind, page, filters: { archive: 'withArchived' }, ...input } as ListQueryInput<ReadModelListKind>).rows.map((row) => row.title)
}

describe('vault isolation in one index', () => {
  it('scopes every list, search and lookup to its vault when both vaults share object ids', () => {
    const { a, b } = twoVaults()
    expect(titles(a, 'task')).toEqual(expect.arrayContaining(['Shared A task', 'Child A']))
    expect(titles(a, 'task').join(' ')).not.toMatch(/\bB\b/)
    expect(titles(b, 'task').join(' ')).not.toMatch(/\bA\b/)
    expect(titles(a, 'project')).toEqual(['Alpha A'])
    expect(titles(a, 'chat')).toEqual(['Chat A'])

    const taskA = at(listRows(a, { kind: 'task', page, filters: { id: 'task_shared' } }).rows, 0)
    expect(taskA.project).toEqual({ id: 'project_alpha', name: 'Alpha A', exists: true })
    expect(taskA.assignees).toEqual([{ id: 'person_riley', name: 'Riley Chen', exists: true }])
    const [projectB] = listRows(b, { kind: 'project', page, filters: { id: 'project_alpha' } }).rows
    expect(projectB).toMatchObject({ taskCount: 2, openSubtaskCount: 1 })

    expect(read(a, 'globalSearchRows', { query: 'shared', options: { kinds: ['task'] } }).map((row) => row.title)).toEqual(['Shared A task'])
    expect(read(b, 'globalSearchRows', { query: 'alpha', options: { kinds: ['project'] } }).map((row) => row.title)).toEqual(['Alpha B'])
    expect(listRows(a, { kind: 'task', page, search: 'child' }).rows.map((row) => row.title)).toEqual(['Child A'])
    expect(read(a, 'objectIdsWithTitle', { kind: 'project', title: 'alpha a' })).toEqual(['project_alpha'])
    expect(read(a, 'objectIdsWithTitle', { kind: 'project', title: 'alpha b' })).toEqual([])
    expect(read(a, 'personIdsForEmail', { email: 'riley@b.test' })).toEqual([])
    expect(read(b, 'personIdsForEmail', { email: 'riley@b.test' })).toEqual(['person_riley'])
    expect(read(a, 'personTextResolution', { text: 'riley@b.test', currentUserId: '' })).toEqual({ status: 'none' })
    expect(read(b, 'personTextResolution', { text: 'riley@b.test', currentUserId: '' })).toMatchObject({ status: 'resolved', id: 'person_riley', via: 'email' })
    expect(read(a, 'objectLinksTo', { toId: 'task_shared' })).toEqual([
      { fromKind: 'note', fromId: 'note_shared', toId: 'task_shared', bodyLine: 0 },
      { fromKind: 'task', fromId: 'task_child', toId: 'task_shared', bodyLine: null },
    ])
    expect(read(a, 'objectReferrers', { ids: ['person_riley'] }).map((row) => row.id)).toEqual(['note_shared', 'project_alpha', 'task_shared', 'team_core'])
    expect(read(a, 'teamMemberIds', { teamId: 'team_core' })).toEqual(['person_riley'])
    expect(read(a, 'objectDescendantIds', { kind: 'task', id: 'task_shared' })).toEqual(['task_child'])
    expect(read(a, 'objectSubtreeHeight', { kind: 'task', id: 'task_shared' })).toBe(1)
    expect(read(a, 'objectSubtreeHeight', { kind: 'task', id: 'task_child' })).toBe(0)
    expect(read(a, 'existingObjectIds', { kind: 'task', ids: ['task_shared', 'task_missing'] })).toEqual(['task_shared'])
    expect(read(a, 'objectColumnValues', { kind: 'project', ids: ['project_alpha'], columns: ['name'] })).toEqual({ project_alpha: { name: 'Alpha A' } })
  })

  it('reindexes and deletes one vault without touching the other', () => {
    const { a, b } = twoVaults()
    a.indexWorkspace([], [], [taskRecordFixture({ id: 'task_shared', name: 'Only A now' })], '/vaults/A')
    expect(titles(a, 'task')).toEqual(['Only A now'])
    expect(titles(a, 'project')).toEqual([])
    expect(titles(b, 'task')).toEqual(expect.arrayContaining(['Shared B task', 'Child B']))
    expect(titles(b, 'project')).toEqual(['Alpha B'])
    expect(listRows(b, { kind: 'task', page, search: 'shared' }).rows.map((row) => row.title)).toEqual(['Shared B task'])

    b.indexWorkspaceDelta({ root: '/vaults/B', deletedPaths: ['task/task_shared.toml', '/vaults/B/chat/chat_260601_120000_0a0a.json'] })
    expect(titles(b, 'task')).toEqual(['Child B'])
    expect(titles(b, 'chat')).toEqual([])
    expect(titles(a, 'task')).toEqual(['Only A now'])
    expect(read(b, 'globalSearchRows', { query: 'shared', options: { kinds: ['task'] } })).toEqual([])
    expect(read(a, 'globalSearchRows', { query: 'only' }).map((row) => row.title)).toEqual(['Only A now'])
  })

  it('scopes a read to a set of vaults through the scope helper', () => {
    const { a } = twoVaults()
    const both = { ...testReadModelDb(a), scope: ['vault_a', 'vault_b'] }
    const rows = queryListRows(both, { kind: 'project', page, filters: { archive: 'withArchived' } }).rows
    expect(rows.map((row) => row.title).sort()).toEqual(['Alpha A', 'Alpha B'])
    // Each row's previews and counts come from its own vault.
    const tasks = queryListRows(both, { kind: 'task', page, filters: { id: 'task_shared' } }).rows
    expect(tasks.map((row) => (row as { project?: { name: string } }).project?.name).sort()).toEqual(['Alpha A', 'Alpha B'])
    expect(queryGlobalSearchRowsFromDb({ ...both, scope: [] }, 'alpha')).toEqual([])
  })

  it('keeps file link rows per vault when both link the same path', () => {
    const conn = openNodeSqliteConnection()
    const a = nodeTestIndex({ conn, vaultId: 'vault_a' })
    const b = nodeTestIndex({ conn, vaultId: 'vault_b' })
    a.indexWorkspace([], [], [noteRecordFixture({ id: 'note_a', body: '![x](/assets/shared.png)' })], '/vaults/A')
    b.indexWorkspace([], [], [noteRecordFixture({ id: 'note_b', body: '![x](/Assets/Shared.png)' })], '/vaults/B')
    expect(queryFileLinkers(testReadModelDb(a), ['assets/shared.png']).map((row) => row.id)).toEqual(['note_a'])
    expect(queryFileLinkers(testReadModelDb(b), ['assets/shared.png']).map((row) => row.id)).toEqual(['note_b'])
    a.indexWorkspace([], [], [], '/vaults/A')
    expect(queryFileLinkers(testReadModelDb(a), ['assets/shared.png'])).toEqual([])
    expect(queryFileLinkers(testReadModelDb(b), ['assets/shared.png']).map((row) => row.id)).toEqual(['note_b'])
  })

  it('stores vault-relative paths and records each vault root', () => {
    const { a } = twoVaults()
    expect(a.db.all('SELECT "path" FROM "task" WHERE "vault_id" = \'vault_a\' ORDER BY "path"').map((row) => row.path)).toEqual(['task/task_child.toml', 'task/task_shared.toml'])
    expect(a.db.get('SELECT "path" FROM "chats" WHERE "vault_id" = \'vault_a\'')?.path).toBe('chat/chat_260601_120000_0a0a.json')
    expect(a.db.all('SELECT "vault_id", "root_path" FROM "vaults" ORDER BY "vault_id"').map((row) => ({ ...row }))).toEqual([
      { vault_id: 'vault_a', root_path: '/vaults/A' },
      { vault_id: 'vault_b', root_path: '/vaults/B' },
    ])
  })
})

/**
 * The indexed tables (and views) of `conn`: every one with a `vault_id` column.
 */
function indexedTables(conn: SqlConnection) {
  return new Set(conn.all("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").map((row) => String(row.name))
    .filter((name) => conn.all(`PRAGMA table_info("${name}")`).some((column) => column.name === 'vault_id')))
}

const sqlKeywords = new Set(['WHERE', 'ON', 'JOIN', 'LEFT', 'INNER', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'AS', 'USING', 'INDEXED', 'WHEN', 'THEN', 'AND', 'OR'])

/** Table references in `sql` (FROM/JOIN "table" [alias]) that are not constrained to a vault. */
function unscopedTableReferences(sql: string, tables: ReadonlySet<string>) {
  const unscoped: string[] = []
  for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+"?(\w+)"?(?:\s+(\w+))?/giu)) {
    const table = at(match, 1)
    if (!tables.has(table)) continue
    const alias = match[2] && !sqlKeywords.has(match[2].toUpperCase()) ? match[2] : undefined
    const scoped = alias ? sql.includes(`${alias}."vault_id"`) : /(^|[^.\w])"vault_id"/u.test(sql)
    if (!scoped) unscoped.push(`${table}${alias ? ` ${alias}` : ''}`)
  }
  return unscoped
}

describe('READ-4 guard: every executed read-model read is vault-scoped', () => {
  it('flags a table read that no vault constrains (the check is live)', () => {
    const tables = new Set(['task', 'task_assignees'])
    expect(unscopedTableReferences('SELECT t."id" FROM "task" t WHERE t."id" = ?', tables)).toEqual(['task t'])
    expect(unscopedTableReferences('SELECT "id" FROM "task" WHERE "id" = ?', tables)).toEqual(['task'])
    expect(unscopedTableReferences('SELECT t."id" FROM "task" t JOIN "task_assignees" ta ON ta."taskId" = t."id" WHERE t."vault_id" = ?', tables)).toEqual(['task_assignees ta'])
    expect(unscopedTableReferences('SELECT t."id" FROM "task" t JOIN "task_assignees" ta ON ta."vault_id" = t."vault_id" WHERE t."vault_id" = ?', tables)).toEqual([])
    expect(unscopedTableReferences('SELECT "id" FROM "task" INDEXED BY "idx_task" WHERE "vault_id" = ?', tables)).toEqual([])
  })

  it('constrains every indexed table of every list, search and lookup read to a vault', () => {
    const recorder = recordingConnection()
    const { a } = twoVaults(recorder.conn)
    const tables = indexedTables(a.db)
    const exercised = new Set<ReadModelOpName>()
    const run = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>) => {
      exercised.add(op)
      return runReadModelOp(op, readModelDb(a.db, a.vaultId), args)
    }
    const reads = recorder.during(() => {
      for (const config of readModelKindConfigs) {
        const kind = config.kind
        const extension = listSqlExtensionForKind(kind) as { filters?: Record<string, unknown>; sortExpressions?: Record<string, unknown> } | undefined
        const inputs: Array<Record<string, unknown>> = [
          {},
          { search: 'alpha riley' },
          ...Object.keys(extension?.filters ?? {}).map((key) => ({ filters: { [key]: key === 'assigneeId' ? 'person_riley' : 'yes', currentUserId: 'person_riley', today: '2026-06-15' } })),
          ...[...readModelSortableColumnNames(kind), ...Object.keys(extension?.sortExpressions ?? {})].map((field) => ({ sort: [{ field, direction: 'asc' as const }] })),
        ]
        for (const input of inputs) run('listRows', { input: { kind, page, ...input } as ListQueryInput<ReadModelListKind> })
        for (const value of ['__none__', '__my_teams__', 'team_core']) run('listRows', { input: { kind: 'task', page, filters: { assigneeId: value, currentUserId: 'person_riley' } } })
        run('aggregateRollup', { input: { kind, page, search: 'alpha' }, op: { op: 'group-by', field: 'id' } })
        run('objectIdsWithTitle', { kind, title: 'Alpha A' })
        run('objectTitleCandidates', { kind })
        run('objectTitleMatches', { kind, query: 'Alpha A' })
        run('globalSearchRowsByIds', { kind, ids: ['task_shared'] })
        run('existingObjectIds', { kind, ids: ['task_shared'] })
        run('maxColumnValue', { kind, column: 'id', where: {} })
        run('objectAncestorIds', { kind, id: 'task_child' })
        run('objectDescendantIds', { kind, id: 'task_shared' })
        run('objectSubtreeHeight', { kind, id: 'task_shared' })
        run('objectIdsForKind', { kind })
      }
      run('listFilterOptions', { kind: 'task' })
      run('globalSearchRows', { query: 'alpha riley', options: { archive: 'withArchived' } })
      run('objectLinksTo', { toId: 'task_shared' })
      run('objectLinksFrom', { fromId: 'note_shared' })
      run('noteBacklinks', { toId: 'task_shared' })
      run('personIdsForEmail', { email: 'riley@a.test' })
      run('personTrackerAccounts', { prefix: 'jira:' })
      run('peopleWithEmails', { emails: ['riley@a.test'] })
      run('personRedirects', { ids: ['person_riley'] })
      run('staleMergedPersonIds', { limit: 50 })
      run('personMergedReferrerCount', { personId: 'person_riley' })
      run('objectReferrers', { ids: ['person_riley'] })
      run('deleteBlockingRefs', { ids: ['person_riley'] })
      run('recurringChainMembers', { rootId: 'task_shared' })
      run('personRoster', {})
      for (const query of ['Riley Chen', 'riley', 'Ril', 'Rilye', 'Chen']) run('personNameMatches', { query })
      run('personCandidatesByIds', { ids: ['person_riley'] })
      run('personFullNameHolders', { names: ['Riley Chen', 'Riley Diaz'] })
      run('peopleMentionedIn', { text: 'ask riley or riley@a.test', limit: 26 })
      run('personContextPage', { limit: 51 })
      for (const text of ['Riley Chen', 'riley', 'Ril', 'Rilye', 'riley@a.test', 'person_riley', 'me']) run('personTextResolution', { text, currentUserId: 'person_riley' })
      run('objectIdsWithColumnContaining', { kind: 'note', column: 'body', text: 'Note' })
      run('fileLinkers', { paths: ['assets/shared.png'] })
      run('objectColumnValues', { kind: 'project', ids: ['project_alpha'], columns: ['name'] })
      run('objectIdsWithColumnValue', { kind: 'task', column: 'name', values: ['Child A'] })
      run('calendarRows', { from: '2026-06-01', to: '2026-06-30', fromInstant: '2026-06-01T00:00:00.000Z', toInstant: '2026-07-01T00:00:00.000Z', search: 'alpha', kinds: [{ kind: 'task' }, { kind: 'note' }, { kind: 'transcript' }, { kind: 'paper' }] })
      run('recurringChainHeads', { today: '2026-06-15' })
      run('recurringOccurrenceTaken', { rootId: 'task_shared', date: '2026-06-16' })
      run('teamMemberIds', { teamId: 'team_core' })
      run('teamIdsForPerson', { personId: 'person_riley' })
      run('teamSubteamEdges', {})
      run('tagSuggestions', { prefix: 'a', limit: 8 })
      run('tagSuggestions', { prefix: '', limit: 8 })
      run('pendingEmbeddingTargets', { model: 'model' })
      run('objectEmbeddingStats', { model: 'model' })
      run('semanticSearchRows', { model: 'model', queryVector: [1, 0] })
      run('indexedVaultCommit', {})
      run('persistedObjectIds', {})
      run('indexTableCounts', {})
      run('countRowsWhereEquals', { table: 'task', column: 'name', value: 'Child A' })
      run('statusSnapshot', {})
      run('validateObjects', { kinds: ['task'] })
    })
    // Every registered read is exercised; only reads that never touch indexed rows by design
    // (sqlite_master's table list, the developer console's arbitrary SQL) are exempt.
    const exempt = new Set<string>(['indexTableNames', 'sqlConsole'])
    expect(Object.keys(readModelOps).filter((op) => !exempt.has(op) && !exercised.has(op as ReadModelOpName))).toEqual([])
    const selects = reads.filter((statement) => /^\s*(SELECT|WITH)\b/iu.test(statement.sql))
    expect(selects.length).toBeGreaterThan(200)
    const offenders = selects.flatMap((statement) => unscopedTableReferences(statement.sql, tables).map((reference) => `${reference}: ${statement.sql.slice(0, 160)}`))
    expect(offenders).toEqual([])
  })
})
