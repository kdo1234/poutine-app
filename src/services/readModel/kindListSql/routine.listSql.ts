// Routine's list SQL. READ-4: SQL stays under src/services/readModel. Names only routine (KIND-2).

import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const routineListSql = {
  filters: {
    enabled: (value, { alias }) => value === 'yes' || value === 'no' ? { where: `${alias}."enabled" = ?`, params: [value === 'yes' ? 1 : 0] } : undefined,
  },
} satisfies ListSqlExtension<'routine'>
