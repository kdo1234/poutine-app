// Source's list SQL. READ-4: SQL stays under src/services/readModel. Names only source (KIND-2).
import { personMemberFilter, yesFilter } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const sourceListSql = {
  filters: {
    personId: personMemberFilter('source', 'people', 'sp_filter'),
    /** "From chats": sources a chat made and nobody kept (D1). */
    fromChats: yesFilter(({ alias }) => ({ where: `coalesce(${alias}."chatId", '') != ''` })),
  },
} satisfies ListSqlExtension<'source'>
