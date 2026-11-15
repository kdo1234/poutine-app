// Person's list SQL. READ-4: SQL stays under src/services/readModel. Names only person (KIND-2).
import { sqlIdentifier } from '../sqlConnection'
import { sameVaultSql } from '../vaultScope'
import { joinSchema, yesFilter, personOpenTaskExistsSql, personTranscriptExistsSql, personActivityCountSql, personFields } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const personListSql = {
  filters: {
    hasOpenTasks: yesFilter(({ alias }) => ({ where: personOpenTaskExistsSql(alias) })),
    hasUrgentOpenTasks: yesFilter(({ alias }) => ({ where: personOpenTaskExistsSql(alias, { urgentOnly: true }) })),
    hasOverdueTasks: yesFilter(({ alias, filters }) => ({ where: personOpenTaskExistsSql(alias, { overdueBefore: true }), params: [filters.today ?? ''] })),
    projectRole: yesFilter(({ alias }) => {
      const members = joinSchema('project', 'members')
      return { where: `(EXISTS (SELECT 1 FROM "project" p_role WHERE ${sameVaultSql('p_role', alias)} AND p_role."ownerId" = ${alias}."id") OR EXISTS (SELECT 1 FROM ${sqlIdentifier(members.tableName)} pm_role WHERE ${sameVaultSql('pm_role', alias)} AND pm_role.${sqlIdentifier(members.targetColumn)} = ${alias}."id"))` }
    }),
    hasNotes: yesFilter(({ alias }) => {
      const notePeople = joinSchema('note', 'people')
      return { where: `EXISTS (SELECT 1 FROM ${sqlIdentifier(notePeople.tableName)} np_role WHERE ${sameVaultSql('np_role', alias)} AND np_role.${sqlIdentifier(notePeople.targetColumn)} = ${alias}."id")` }
    }),
    hasTranscripts: yesFilter(({ db, alias }) => ({ where: personTranscriptExistsSql(db.conn, alias) })),
  },
  // The full name is the stored `name_sort` column (schema.ts `readModelStoredSortKeys`; it also orders the `name` sort).
  sortExpressions: {
    activity: ({ db, alias }) => personActivityCountSql(db.conn, alias),
  },
  rowFields: (db, rows) => personFields(db, rows),
} satisfies ListSqlExtension<'person'>
