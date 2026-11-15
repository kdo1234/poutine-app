import { describe, expect, it } from 'vitest'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { cpuMillis } from '../../test/cpuTime'
import { nodeTestIndex, recordingConnection, testReadModelDb } from '../../test/readModelTestDb'
import { readModelKindConfigs } from './config'
import { deleteReadModelRows, upsertReadModelRows } from './indexer'
import { explainReadModelListQueryFromDb, queryGlobalSearchRowsFromDb, queryListRows } from './queries'
import { deriveKindSchema, readModelStoredSortColumn } from './schema'
import type { SqlConnection, SqlParam } from './sqlConnection'
import type { ListQueryInput, ReadModelListKind } from './types'
import { runReadModelOp } from './client/ops'

// Query-plan budgets of the index on node:sqlite (FTS5), the device index backend: index
// writes never scan an FTS table, the default list page is an index walk, and a page's row
// hydration is a bounded number of statements.

function planOf(conn: SqlConnection, sql: string, params: readonly SqlParam[]) {
  return conn.all(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => String(row.detail))
}

/** Plan lines that scan an FTS table with no constraint (a full scan of the virtual table). */
function ftsScans(conn: SqlConnection, statements: ReadonlyArray<{ sql: string; params: readonly SqlParam[] }>) {
  return statements
    .filter((statement) => /_fts\b/u.test(statement.sql) && !/^\s*(CREATE|DROP|PRAGMA)\b/iu.test(statement.sql))
    .flatMap((statement) => planOf(conn, statement.sql, statement.params)
      .filter((line) => /SCAN \w+_fts\b(?! VIRTUAL TABLE INDEX \d+:\S)/u.test(line))
      .map((line) => `${line} ← ${statement.sql.slice(0, 120)}`))
}

describe('index write plans: FTS rows are rowid point operations', () => {
  it('never scans an FTS table to upsert, validate or delete an object', () => {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    const db = testReadModelDb(index)
    index.indexWorkspace([], [], Array.from({ length: 20 }, (_, n) => taskRecordFixture({ id: `task_${n}`, name: `Task ${n}` })), '/vault')
    const upserts = recorder.during(() => {
      upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_3', name: 'Renamed' }), 'task/task_3.toml')
      upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: 'A note' }), 'note/note_1.md')
      index.indexWorkspaceDelta({ root: '/vault', objects: [taskRecordFixture({ id: 'task_4', name: 'Again' })] })
    })
    const deletes = recorder.during(() => {
      deleteReadModelRows(db, 'task', { id: 'task_5' })
      deleteReadModelRows(db, 'task', { path: 'task/task_6.toml' })
      index.indexWorkspaceDelta({ root: '/vault', deletedPaths: ['task/task_7.toml'] })
    })
    expect(upserts.some((statement) => /_fts/u.test(statement.sql))).toBe(true)
    expect(deletes.some((statement) => /_fts/u.test(statement.sql))).toBe(true)
    expect(ftsScans(index.db, [...upserts, ...deletes])).toEqual([])
    // The FTS rows follow their owners (same rowid, still searchable).
    expect(queryListRows(testReadModelDb(index), { kind: 'task', search: 'renamed', page: { limit: 10, offset: 0 } }).rows.map((row) => row.id)).toEqual(['task_3'])
    expect(queryListRows(testReadModelDb(index), { kind: 'task', search: 'task', page: { limit: 50, offset: 0 }, filters: { archive: 'withArchived' } }).totalCount).toBe(15)
  })

  it('flags an id lookup on an FTS table (the check is live)', () => {
    const index = nodeTestIndex()
    expect(ftsScans(index.db, [{ sql: 'SELECT 1 FROM "task_fts" WHERE "id" = ?', params: ['task_1'] }])).toHaveLength(1)
    expect(ftsScans(index.db, [{ sql: 'SELECT 1 FROM "task_fts" WHERE rowid = ?', params: [1] }])).toEqual([])
  })
})

describe('list plans: the default page walks an index', () => {
  const kindsWithOrderIndex = readModelKindConfigs
    .map((config) => config.kind)
    .filter((kind) => deriveKindSchema(kind).indexes.some((index) => index.name.endsWith('_list_order')))

  it('gives most kinds a default list-order index', () => {
    expect(kindsWithOrderIndex).toEqual(expect.arrayContaining(['task', 'note', 'project', 'transcript', 'chat']))
  })

  it.each(kindsWithOrderIndex)('%s: the default sort of the active list needs no temp B-tree', (kind) => {
    const db = testReadModelDb(nodeTestIndex())
    const { plan } = explainReadModelListQueryFromDb(db, { kind, filters: { archive: 'active' }, page: { limit: 50, offset: 0 } } as ListQueryInput<ReadModelListKind>)
    expect(plan.join('\n')).toMatch(new RegExp(`idx_${deriveKindSchema(kind).tableName}_list_order\\b`))
    expect(plan.join('\n')).not.toMatch(/TEMP B-TREE FOR ORDER BY/)
  })

  it.each(kindsWithOrderIndex.filter((kind) => kind !== 'chat'))('%s: the default sort of the withArchived list needs no temp B-tree', (kind) => {
    const db = testReadModelDb(nodeTestIndex())
    const { plan } = explainReadModelListQueryFromDb(db, { kind, filters: { archive: 'withArchived' }, page: { limit: 50, offset: 0 } } as ListQueryInput<ReadModelListKind>)
    expect(plan.join('\n')).toMatch(new RegExp(`idx_${deriveKindSchema(kind).tableName}_list_order_all\\b`))
    expect(plan.join('\n')).not.toMatch(/TEMP B-TREE FOR ORDER BY/)
  })

  it('the People list orders by its stored name sort key (an index walk, no expression sort)', () => {
    const db = testReadModelDb(nodeTestIndex())
    const { plan, sql } = explainReadModelListQueryFromDb(db, { kind: 'person', filters: { archive: 'active' }, sort: [{ field: 'name', direction: 'asc' }], page: { limit: 50, offset: 0 } } as ListQueryInput<ReadModelListKind>)
    expect(plan.join('\n')).toMatch(/idx_person_list_order\b/)
    expect(plan.join('\n')).not.toMatch(/TEMP B-TREE/)
    expect(sql).toMatch(/"name_sort"/)
    expect(sql).not.toMatch(/lower\(trim\(/)
  })

  // Every sort a main list offers (`objectListReadModelSortFields`), in the list's default
  // direction (the sort dropdown keeps the direction), walks an index.
  const offeredSorts: Array<[ReadModelListKind, string, 'asc' | 'desc']> = [
    ['task', 'dueDate', 'desc'], ['task', 'name', 'desc'],
    ['note', 'createdAt', 'desc'],
    ['project', 'updatedAt', 'asc'],
    ['person', 'updatedAt', 'asc'],
    ['transcript', 'date', 'desc'], ['transcript', 'name', 'desc'],
    ['paper', 'date', 'desc'], ['paper', 'name', 'desc'],
  ]
  it.each(offeredSorts)('%s sorted by %s %s needs no temp B-tree', (kind, field, direction) => {
    const db = testReadModelDb(nodeTestIndex())
    const { plan } = explainReadModelListQueryFromDb(db, { kind, filters: { archive: 'active' }, sort: [{ field, direction }], page: { limit: 50, offset: 0 } } as ListQueryInput<ReadModelListKind>)
    expect(plan.join('\n')).toMatch(new RegExp(`idx_${deriveKindSchema(kind).tableName}_list_${readModelStoredSortColumn(kind, field) ?? field}\\b`))
    expect(plan.join('\n')).not.toMatch(/TEMP B-TREE/)
  })
})

describe('list page cost: a bounded number of statements', () => {
  function seeded() {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    index.indexWorkspace([], [], [
      ...Array.from({ length: 30 }, (_, n) => personRecordFixture({ id: `person_${n}`, firstName: `P${n}`, lastName: 'Example' })),
      ...Array.from({ length: 30 }, (_, n) => projectRecordFixture({ id: `project_${n}`, name: `Project ${n}`, ownerId: `person_${n}`, members: [`person_${(n + 1) % 30}`] })),
      ...Array.from({ length: 150 }, (_, n) => taskRecordFixture({ id: `task_${n}`, name: `Task ${n}`, projectId: `project_${n % 30}`, assignees: [`person_${n % 30}`, `person_${(n + 7) % 30}`], parentTaskId: n > 100 ? `task_${n - 100}` : undefined })),
      ...Array.from({ length: 40 }, (_, n) => noteRecordFixture({ id: `note_${n}`, body: `Note ${n}`, people: [`person_${n % 30}`], projectId: `project_${n % 30}` })),
    ], '/vault')
    return { index, recorder }
  }

  it.each(['task', 'project', 'person', 'note'] as const)('%s: a 100-row page costs the same statements as a 5-row page', (kind) => {
    const { index, recorder } = seeded()
    const statementsFor = (limit: number) => recorder.during(() => {
      const result = queryListRows(testReadModelDb(index), { kind, filters: { archive: 'withArchived' }, page: { limit, offset: 0 } })
      expect(result.rows.length).toBe(Math.min(limit, result.totalCount))
    }).length
    const small = statementsFor(5)
    const large = statementsFor(100)
    expect(large).toBe(small)
    expect(large).toBeLessThanOrEqual(15)
  })
})

describe('person name matching plans: index seeks, never a walk of the people', () => {
  function personPlans(op: Parameters<typeof runReadModelOp>[0], args: unknown) {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    index.indexWorkspace([], [], Array.from({ length: 30 }, (_, n) => personRecordFixture({ id: `person_${n}`, firstName: `Robin${n}`, lastName: `Hale${n}`, emails: [`user${n}@x.test`], favorite: n === 3 })), '/vault')
    const statements = recorder.during(() => { runReadModelOp(op, testReadModelDb(index), args as never) })
    return statements.map((statement) => planOf(index.db, statement.sql, statement.params).join(' | '))
  }
  /** A step that walks every person (or every key of one kind) of the vault. */
  const wholeVaultStep = /\((?:vault_id=\?)(?: AND kind=\?)?\)/

  it('looks up exact names, prefixes and fuzzy candidates by key, and each address list by its person', () => {
    const exact = personPlans('personNameMatches', { query: 'Robin3' }).join('\n')
    expect(exact).toMatch(/SEARCH k USING PRIMARY KEY \(vault_id=\? AND kind=\? AND key=\?\)/)
    expect(exact).toMatch(/SEARCH e USING COVERING INDEX idx_person_emails_personId \(vault_id=\? AND personId=\?\)/)
    const prefix = personPlans('personNameMatches', { query: 'Hal' }).join('\n')
    expect(prefix).toMatch(/\(vault_id=\? AND kind=\? AND key>\? AND key<\?\)/)
    const fuzzy = personPlans('personNameMatches', { query: 'Robni3' }).join('\n')
    expect(fuzzy).toMatch(/person_fuzzy_fts VIRTUAL TABLE INDEX 0:M/)
    expect(fuzzy).toMatch(/SEARCH t USING INTEGER PRIMARY KEY \(rowid=\?\)/)
    for (const plan of [exact, prefix, fuzzy]) expect(plan).not.toMatch(wholeVaultStep)
  })

  it('pages everyone favourites first through the favourite index, then an ordered walk of the name keys that stops at the page', () => {
    const [favorites, others] = personPlans('personContextPage', { limit: 5 })
    expect(favorites).toMatch(/SEARCH p USING INDEX idx_person_favorite \(vault_id=\? AND favorite=\?\)/)
    expect(others).toMatch(/^SEARCH f USING PRIMARY KEY \(vault_id=\? AND kind=\?\)/)
    expect(others).not.toMatch(/TEMP B-TREE FOR ORDER BY/)
  })

  it('finds mentioned people, same-name holders and people by id by key', () => {
    expect(personPlans('peopleMentionedIn', { text: 'ask robin3 and user4@x.test', limit: 26 }).join('\n')).not.toMatch(wholeVaultStep)
    expect(personPlans('personFullNameHolders', { names: ['Robin3 Hale3'] })).toEqual([expect.stringMatching(/^SEARCH k USING PRIMARY KEY \(vault_id=\? AND kind=\? AND key=\?\)$/)])
    expect(personPlans('personCandidatesByIds', { ids: ['person_3'] }).join('\n')).toMatch(/SEARCH p USING INDEX sqlite_autoindex_person_1 \(vault_id=\? AND id=\?\)/)
  })
})

// PF1/PF2 (sweep 19): a note's title is a stored column (first line, at most 200 chars) and
// its list and search rows carry `title` + `excerpt`, never the body, so one huge note costs a
// list page or a global search no more than a short one.
describe('huge notes: list and search rows never carry the body', () => {
  const hugeBody = `# Harbor plan\n\n${'harbor budget line of text '.repeat(200_000)}`.slice(0, 5 * 1024 * 1024)
  function seeded() {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    index.indexWorkspace([], [], [
      noteRecordFixture({ id: 'note_huge', body: hugeBody }),
      ...Array.from({ length: 30 }, (_, n) => noteRecordFixture({ id: `note_${n}`, body: `Harbor note ${n}\nsecond line` })),
      ...Array.from({ length: 10 }, (_, n) => taskRecordFixture({ id: `task_${n}`, name: `Harbor task ${n}` })),
    ], '/vault')
    return { index, recorder, db: testReadModelDb(index) }
  }

  it('a list page holding a 5 MB note is under 256 KB, its title is the first line and its excerpt at most 300 chars', () => {
    const { db } = seeded()
    const result = queryListRows(db, { kind: 'note', filters: { archive: 'withArchived' }, page: { limit: 100, offset: 0 } })
    const huge = result.rows.find((row) => row.id === 'note_huge')!
    expect(huge.title).toBe('Harbor plan')
    expect(Array.from(huge.excerpt).length).toBeLessThanOrEqual(300)
    expect(huge.excerpt.startsWith('# Harbor plan')).toBe(true)
    expect(huge).not.toHaveProperty('body')
    expect(huge.fields).not.toHaveProperty('body')
    expect(JSON.stringify(result.rows).length).toBeLessThan(256 * 1024)
  })

  it('global search over a 5 MB note costs under 200 ms of CPU, with the stored title', () => {
    const { db } = seeded()
    queryGlobalSearchRowsFromDb(db, 'harbor')
    let rows: ReturnType<typeof queryGlobalSearchRowsFromDb> = []
    const cpuMs = cpuMillis(() => { rows = queryGlobalSearchRowsFromDb(db, 'harbor') })
    expect(rows.find((row) => row.id === 'note_huge')?.title).toBe('Harbor plan')
    expect(JSON.stringify(rows).length).toBeLessThan(256 * 1024)
    expect(cpuMs).toBeLessThan(200)
  })

  it('the note title sort orders by the stored title column through an index', () => {
    const { db, index } = seeded()
    const rows = queryListRows(db, { kind: 'note', filters: { archive: 'withArchived' }, sort: [{ field: 'body', direction: 'asc' }], page: { limit: 3, offset: 0 } }).rows
    expect(rows.map((row) => row.title)).toEqual(['Harbor note 0', 'Harbor note 1', 'Harbor note 10'])
    const plan = explainReadModelListQueryFromDb(testReadModelDb(index), { kind: 'note', filters: { archive: 'active' }, sort: [{ field: 'body', direction: 'asc' }], page: { limit: 3, offset: 0 } })
    expect(JSON.stringify(plan)).not.toMatch(/"body"/u)
  })
})

// PF13 (sweep 19): global search reads the schema once (a cached table set per connection,
// checked by `PRAGMA schema_version`), never a `sqlite_master` probe per kind or branch.
describe('global search schema probes', () => {
  it('runs no sqlite_master probe per kind once the connection has read its schema', () => {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    index.indexWorkspace([], [], [taskRecordFixture({ id: 'task_1', name: 'Harbor' }), noteRecordFixture({ id: 'note_1', body: 'Harbor' })], '/vault')
    const db = testReadModelDb(index)
    queryGlobalSearchRowsFromDb(db, 'harbor plan')
    const statements = recorder.during(() => { queryGlobalSearchRowsFromDb(db, 'harbor plan') })
    expect(statements.filter((statement) => /sqlite_master/iu.test(statement.sql))).toEqual([])
    expect(statements.length).toBeLessThanOrEqual(2)
  })

  it('sees a table dropped on the same connection (the cache follows the schema version)', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [taskRecordFixture({ id: 'task_1', name: 'Harbor' }), noteRecordFixture({ id: 'note_1', body: 'Harbor' })], '/vault')
    const db = testReadModelDb(index)
    expect(queryGlobalSearchRowsFromDb(db, 'harbor').map((row) => row.kind).sort()).toEqual(['note', 'task'])
    index.db.run('DROP TABLE "note_fts"')
    index.db.run('DROP TABLE "note"')
    expect(queryGlobalSearchRowsFromDb(db, 'harbor').map((row) => row.kind)).toEqual(['task'])
  })
})
