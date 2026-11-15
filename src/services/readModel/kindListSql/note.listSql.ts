// Note's list SQL. READ-4: SQL stays under src/services/readModel. Names only note (KIND-2).
import { projectIdListFilter, personMemberFilter, boundFilter, tagFilter, pageTags } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const noteListSql = {
  filters: {
    updatedFrom: boundFilter((alias) => `substr(${alias}."updatedAt", 1, 10)`, '>='),
    updatedTo: boundFilter((alias) => `substr(${alias}."updatedAt", 1, 10)`, '<='),
    personId: personMemberFilter('note', 'people', 'np_filter'),
    projectIds: (value, { alias }) => projectIdListFilter(value, alias),
    tag: tagFilter('note'),
  },
  rowFields: (db, rows) => pageTags(db, 'note', rows),
} satisfies ListSqlExtension<'note'>
