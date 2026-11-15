// Paper's list SQL. READ-4: SQL stays under src/services/readModel. Names only paper (KIND-2).
import { paperListTitle } from '../../../domain/references'
import { str, personMemberFilter, boundFilter, yesFilter, recordedDateSql, openTaskLinkedExistsSql } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const paperListSql = {
  filters: {
    participantId: personMemberFilter('paper', 'participants', 'pp_filter'),
    dateFrom: boundFilter(recordedDateSql, '>='),
    dateTo: boundFilter(recordedDateSql, '<='),
    hasOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t_paper', 'sourcePaperId', alias) })),
    hasUrgentOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t_paper', 'sourcePaperId', alias, { urgentOnly: true }) })),
  },
  rowFields: (_db, rows) => rows.map(({ raw }) => ({ title: paperListTitle({ date: str(raw.date), name: str(raw.name) }) })),
} satisfies ListSqlExtension<'paper'>
