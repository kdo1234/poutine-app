import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { GeneratedTaskListFilters } from '../../domain/poutineRules'
import { taskMatchesListFiltersOracle } from '../../test/taskListFilterOracle'
import { taskListLeadingColumns, taskListLeadingOrderClauses, taskListRules, taskListSortColumn } from '../../domain/taskListRules'
import type { TaskRecord } from '../../domain/types'
import { readModelKindConfigs } from './config'
import { upsertReadModelRows } from './indexer'
import { genericListSql, genericListWhere } from './listSql'
import { listSqlExtensionForKind } from './listSqlExtensions'
import { queryListRows, readModelListQueryKinds } from './queries'
import { compileRuleSql } from './ruleSql'
import { deriveKindSchema, readModelSourceFieldForKind } from './schema'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { at } from '../../test/at';

describe('config-driven list SQL', () => {
  it('registers the extension filters the study kind adds to its list', () => {
    expect(Object.keys(listSqlExtensionForKind('study').filters ?? {})).toContain('upNextQueued')
  })

  it('lists team, learnday and learnpack from their generated config alone', () => {
    for (const kind of ['team', 'learnday', 'learnpack'] as const) expect(listSqlExtensionForKind(kind), kind).toEqual({})
  })

  it('declares previews, related-name search and extension filters on real fields', () => {
    for (const config of readModelKindConfigs) {
      const joins = new Set(deriveKindSchema(config.kind).joins.map((join) => join.sourceField))
      const references = [...config.listRow?.relatedPreviewRows ?? [], ...listSqlExtensionForKind(config.kind).relatedNameSearch ?? []]
      for (const field of references) {
        expect(joins.has(field) || Boolean(readModelSourceFieldForKind(config.kind, field)?.references), `${config.kind}.${field}`).toBe(true)
      }
      for (const field of config.equalityFilters ?? []) {
        expect(deriveKindSchema(config.kind).columns.map((column) => column.name), `${config.kind}.${field}`).toContain(field)
      }
    }
  })

  it('derives search from the fts columns: a quoted trigram MATCH and the word index, never a LIKE (SQ2 D1)', () => {
    const index = nodeTestIndex()
    const input = { kind: 'team' as const, search: 'core', filters: { archive: 'active' as const }, page: { limit: 10, offset: 0 } }
    // The matches stay a subquery (never one bound variable per match), matched by (vault, id).
    const words = 'SELECT swk."vault_id", swk."id" FROM "search_words" JOIN "search_words_key" swk ON swk."rowid" = "search_words".rowid WHERE "search_words" MATCH ? AND swk."kind" = ? AND swk."vault_id" = ?'
    const fts = genericListSql(testReadModelDb(index), input)
    expect(fts.countSql).toBe(`SELECT COUNT(*) AS count FROM "team" team WHERE team."vault_id" = ? AND team."archived" = ? AND (team."vault_id", team."id") IN (SELECT "vault_id", "id" FROM (SELECT stm."vault_id", stm."id" FROM "team_fts" stm WHERE stm."team_fts" MATCH ? AND stm."vault_id" = ? UNION ALL ${words}))`)
    expect(fts.params).toEqual(['vault_test', 0, '{"name" "description"} : "core"', 'vault_test', '{"title" "body"} : "core"*', 'team', 'vault_test'])
    // A term under 3 characters has no trigram: the word index's prefix alone.
    const short = genericListSql(testReadModelDb(index), { ...input, search: 'co' })
    expect(short.countSql).toBe(`SELECT COUNT(*) AS count FROM "team" team WHERE team."vault_id" = ? AND team."archived" = ? AND (team."vault_id", team."id") IN (${words})`)
    expect(short.params).toEqual(['vault_test', 0, '{"title" "body"} : "co"*', 'team', 'vault_test'])
    // Text with no term (only emoji) matches nothing (FR44).
    expect(genericListSql(testReadModelDb(index), { ...input, search: '🎉' }).countSql).toContain('AND 0')
  })
})

describe('a report row names its routine (D12)', () => {
  it("a report row's preview key is routine", () => {
    const db = testReadModelDb(nodeTestIndex())
    const routine = createBlankObjectRecord('routine', { id: 'routine_weekly', name: 'Weekly review' })
    const report = createBlankObjectRecord('report', { id: 'report_one', title: 'Run', routineId: 'routine_weekly' })
    upsertReadModelRows(db, 'routine', routine, 'routine/routine_weekly.toml')
    upsertReadModelRows(db, 'report', report, 'report/report_one.md')
    const [row] = queryListRows(db, { kind: 'report', filters: { archive: 'withArchived' }, page: { limit: 10, offset: 0 } }).rows
    expect(row?.routine?.name).toBe('Weekly review')
    expect(Object.keys(row ?? {})).not.toContain('schedule')
  })
})

describe('projectIds list filters (A4)', () => {
  it('matches tasks, notes and transcripts in the named projects', () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    const task = createBlankObjectRecord('task', { id: 'task_child', name: 'Nested', projectId: 'project_child' })
    const note = createBlankObjectRecord('note', { id: 'note_child', body: 'Nested note', projectId: 'project_child' })
    const transcript = createBlankObjectRecord('transcript', { id: 'transcript_child', name: 'Nested call', projectId: 'project_child' })
    upsertReadModelRows(db, 'task', task, 'task/task_child.toml')
    upsertReadModelRows(db, 'note', note, 'note/note_child.md')
    upsertReadModelRows(db, 'transcript', transcript, 'transcript/transcript_child.toml')
    const ids = ['project_current', 'project_child']
    for (const kind of ['task', 'note', 'transcript'] as const) {
      const where = genericListWhere(db, { kind, filters: { projectIds: ids, archive: 'withArchived' }, page: { limit: 10, offset: 0 } })
      expect(where.sql, kind).toContain('IN (?, ?)')
      expect(where.params, kind).toEqual(expect.arrayContaining(ids))
      const rows = queryListRows(db, { kind, filters: { projectIds: ids, archive: 'withArchived' }, page: { limit: 10, offset: 0 } }).rows
      expect(rows.map((row) => row.id), kind).toEqual([`${kind}_child`])
      const one = queryListRows(db, { kind, filters: { projectId: 'project_current', archive: 'withArchived' }, page: { limit: 10, offset: 0 } }).rows
      expect(one, kind).toEqual([])
    }
  })
})

describe('task-list.yaml sort as SQL (KIND-2)', () => {
  it('sorts pinned, then urgent, then the column named by the rule', () => {
    expect(taskListLeadingOrderClauses('t')).toEqual(['t."pinned" DESC', 't."urgent" DESC'])
    // The index columns come from the descriptor's listOrder. They must match the rules, minus pinned (always first).
    expect(readModelKindConfigs.find((config) => config.kind === 'task')?.listOrder?.priorityDesc).toEqual(taskListLeadingColumns().filter((field) => field !== 'pinned'))
    expect(taskListSortColumn('due')).toBe('dueDate')
    expect(taskListSortColumn('title')).toBe('name')
    expect(taskListSortColumn('updated')).toBe('updatedAt')
    expect(taskListSortColumn('dueDate')).toBe('dueDate')
    expect(taskListSortColumn('status')).toBeUndefined()
    const index = nodeTestIndex()
    const due = genericListSql(testReadModelDb(index), { kind: 'task', sort: [{ field: 'dueDate', direction: 'asc' }], page: { limit: 10, offset: 0 } })
    expect(due.order.terms.map((term) => `${term.expr} ${term.direction}`)).toEqual([
      't."pinned" DESC',
      't."urgent" DESC',
      `(t."dueDate" IS NULL OR t."dueDate" = '') ASC`,
      't."dueDate" ASC',
      't."id" ASC',
    ])
    const note = genericListSql(testReadModelDb(index), { kind: 'note', sort: [{ field: 'updatedAt', direction: 'desc' }], page: { limit: 10, offset: 0 } })
    expect(note.order.terms.map((term) => term.expr)).toContain('n."pinned"')
    expect(note.order.terms.some((term) => term.expr.includes('urgent'))).toBe(false)
  })
})

describe('task-list.yaml filters as SQL', () => {
  const today = '2026-06-15'
  const tasks: TaskRecord[] = [
    ['task_a', 'new', '2026-06-10', false],
    ['task_b', 'open', today, true],
    ['task_c', 'done', '2026-06-01', true],
    ['task_d', 'open', '', false],
    ['task_e', 'new', '2026-07-01', false],
    ['task_f', 'done', today, false],
  ].map(([id, status, dueDate, urgent]) => createBlankObjectRecord('task', { id: id as string, name: id as string, status: status as TaskRecord['status'], dueDate: dueDate as string, urgent: urgent as boolean }))

  it('compiles every filter rule', () => {
    for (const [group, rules] of Object.entries(taskListRules.filters)) {
      for (const [id, expression] of Object.entries(rules)) {
        expect(() => compileRuleSql(expression, { root: 'task', kind: 'task', alias: 't', bindings: { today } }), `${group}.${id}`).not.toThrow()
      }
    }
    expect(compileRuleSql(at(taskListRules.filters.status, 'all'), { root: 'task', kind: 'task', alias: 't', bindings: {} })).toBeNull()
    expect(compileRuleSql(at(taskListRules.filters.due, 'none'), { root: 'task', kind: 'task', alias: 't', bindings: {} })?.sql).toBe('NOT (t."dueDate" IS NOT NULL AND t."dueDate" <> \'\')')
  })

  it('keeps the same tasks in SQL as the in-memory rule evaluator', async () => {
    const index = nodeTestIndex()
    for (const task of tasks) upsertReadModelRows(testReadModelDb(index), 'task', task, `task/${task.id}.toml`)
    const groups = taskListRules.filters
    for (const status of Object.keys(groups.status) as Array<GeneratedTaskListFilters['status']>) {
      for (const priority of Object.keys(groups.priority) as Array<GeneratedTaskListFilters['priority']>) {
        for (const due of Object.keys(groups.due) as Array<GeneratedTaskListFilters['due']>) {
          const filters = { status, priority, due }
          const expected = tasks.filter((task) => taskMatchesListFiltersOracle({ ...task }, filters, today)).map((task) => task.id).sort()
          const rows = queryListRows(testReadModelDb(index), { kind: 'task', filters: { ...filters, today }, page: { limit: 50, offset: 0 } }).rows
          expect(rows.map((row) => row.id).sort(), JSON.stringify(filters)).toEqual(expected)
        }
      }
    }
  })

  it('sorts an empty due date last in both directions (N12)', () => {
    const index = nodeTestIndex()
    for (const task of tasks) upsertReadModelRows(testReadModelDb(index), 'task', task, `task/${task.id}.toml`)
    const order = (direction: 'asc' | 'desc') => queryListRows(testReadModelDb(index), { kind: 'task', sort: [{ field: 'dueDate', direction }], page: { limit: 50, offset: 0 } }).rows.map((row) => row.id)
    expect(order('asc').at(-1)).toBe('task_d')
    expect(order('desc').at(-1)).toBe('task_d')
    expect(order('asc').slice(0, 2)).toEqual(['task_c', 'task_b'])
  })
})

describe('the archive filter', () => {
  it('archive filters every kind the same way', () => {
    const db = testReadModelDb(nodeTestIndex())
    for (const kind of readModelListQueryKinds) {
      const where = (archive: 'active' | 'archived' | 'withArchived') => genericListWhere(db, { kind, filters: { archive }, page: { limit: 10, offset: 0 } } as Parameters<typeof genericListWhere>[1])
      expect(where('active').sql, kind).toContain('"archived" = ?')
      expect(where('active').params, kind).toContain(0)
      expect(where('archived').params, kind).toContain(1)
      if (kind !== 'chat') expect(where('withArchived').sql, kind).not.toContain('"archived" = ?')
    }
  })

  it('no list filter type has an archived member', () => {
    const types = readFileSync(resolve(__dirname, 'kindReadModelTypes.generated.ts'), 'utf8')
    expect(types.match(/^\s+archived\?: boolean$/gmu) ?? []).toEqual([])
  })
})
