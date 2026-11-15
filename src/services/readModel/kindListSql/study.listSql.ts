// Study's list SQL. READ-4: SQL stays under src/services/readModel. Names only study (KIND-2).
import { sameVaultSql } from '../vaultScope'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const studyListSql = {
  filters: {
    // Concepts in Up next (upNextAt set), or not in it.
    upNextQueued: (value, { alias }) => value === undefined ? undefined : { where: value ? `COALESCE(${alias}."upNextAt", '') != ''` : `COALESCE(${alias}."upNextAt", '') = ''` },
    // The resume point: the study of the row's vault listened to most recently, on any
    // device. MAX over the indexed column, among the studies the archive filter keeps;
    // pinned order can't win.
    listenedLatest: (value, { alias, filters }) => {
      if (!value) return undefined
      const archivedValue = filters.archive && filters.archive !== 'withArchived' ? filters.archive === 'archived' : undefined
      const archived = archivedValue === undefined ? '' : ` AND latest."archived" = ${archivedValue ? 1 : 0}`
      return { where: `COALESCE(${alias}."listenedAt", '') != '' AND ${alias}."listenedAt" = (SELECT MAX(latest."listenedAt") FROM "study" latest WHERE ${sameVaultSql('latest', alias)} AND COALESCE(latest."listenedAt", '') != ''${archived})` }
    },
  },
} satisfies ListSqlExtension<'study'>
