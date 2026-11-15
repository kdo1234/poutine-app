// Project's list SQL. READ-4: SQL stays under src/services/readModel. Names only project (KIND-2).
import { sqlIdentifier } from '../sqlConnection'
import { sameVaultSql, vaultIdColumn, vaultScopeSql, type ReadModelDb } from '../vaultScope'
import { sqlInClause } from '../sqlInList'
import { recursiveCteDepthCap } from '../recursiveCte'
import { archivedProjectAncestorsSql } from '../projectParentWalk'
import { type ListQueryInput } from '../types'
import { joinSchema, str, personOrMergedSql, yesFilter, openTaskLinkedExistsSql, projectRelatedRowsExistSql, projectActivityCountSql, projectCounts } from '../listSqlHelpers'
import { readModelListColumnNames } from '../schema'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const projectListSql = {
  extraRows: projectActiveAncestorRaws,
  filters: {
    personId: (value, { alias }) => {
      if (typeof value !== 'string' || !value) return undefined
      const members = joinSchema('project', 'members')
      // The owner or a member, by the person's id or an id merged into them (KIND-3).
      const owner = personOrMergedSql(`${alias}."ownerId"`, alias, 'po_merged')
      const member = personOrMergedSql(`pm_filter.${sqlIdentifier(members.targetColumn)}`, 'pm_filter', 'pm_merged')
      return { where: `(${owner} OR EXISTS (SELECT 1 FROM ${sqlIdentifier(members.tableName)} pm_filter WHERE ${sameVaultSql('pm_filter', alias)} AND pm_filter.${sqlIdentifier(members.ownerColumn)} = ${alias}."id" AND ${member}))`, params: [value, value, value, value] }
    },
    pinned: (value, { alias }) => value === 'yes' ? { where: `${alias}."pinned" = 1` } : value === 'no' ? { where: `(${alias}."pinned" = 0 OR ${alias}."pinned" IS NULL)` } : undefined,
    hasOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t', 'projectId', alias) })),
    hasUrgentOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t', 'projectId', alias, { urgentOnly: true }) })),
    hasOverdueTasks: yesFilter(({ alias, filters }) => ({ where: openTaskLinkedExistsSql('t', 'projectId', alias, { overdueBefore: true }), params: [filters.today ?? ''] })),
    hasNotes: yesFilter(({ db, alias }) => ({ where: projectRelatedRowsExistSql(db.conn, ['note', 'notes'], alias) })),
    hasTranscripts: yesFilter(({ db, alias }) => ({ where: projectRelatedRowsExistSql(db.conn, ['transcript', 'transcripts'], alias) })),
  },
  sortExpressions: {
    activity: ({ db, alias }) => projectActivityCountSql(db.conn, alias),
  },
  rowFields: (db, rows) => projectCounts(db, rows),
} satisfies ListSqlExtension<'project'>

/**
 * Archived ancestors of the active page (A5), so those children stay under a row instead
 * of looking like roots. The active list itself stays `archived = 0` and walks
 * `idx_project_list_order`. An archived project with no active descendant on the page stays out.
 */
function projectActiveAncestorRaws(db: ReadModelDb, input: ListQueryInput<'project'>, rows: readonly { id: string }[]): Record<string, unknown>[] {
  const filters = input.filters
  // Only the active list. The activity sort and the unfiltered list stay the indexed query they already are.
  if (!filters || filters.archive !== 'active' || rows.length === 0) return []
  const present = new Set(rows.map((row) => row.id))
  const ids = [...present]
  const active = vaultScopeSql(db.scope, 'active_project')
  const pageIds = sqlInClause('active_project."id"', ids)
  const columns = [vaultIdColumn, ...readModelListColumnNames('project')].map((column) => `shelf.${sqlIdentifier(column)}`).join(', ')
  const ancestors = archivedProjectAncestorsSql({
    activeSql: active.sql,
    pageIdsSql: pageIds.sql,
    ancestorSameVault: sameVaultSql('ancestor_project', 'walk'),
    shelfSameVault: sameVaultSql('shelf', 'walk'),
    depthCap: recursiveCteDepthCap,
    columns,
  })
  const found = db.conn.all(ancestors, [...active.params, ...pageIds.params])
  return found.filter((raw) => !present.has(str(raw.id)))
}
