// Transcript's list SQL. READ-4: SQL stays under src/services/readModel. Names only transcript (KIND-2).
import { projectIdListFilter, personMemberFilter, boundFilter, yesFilter, recordedDateSql, openTaskLinkedExistsSql } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const transcriptListSql = {
  filters: {
    participantId: personMemberFilter('transcript', 'participants', 'tp_filter'),
    dateFrom: boundFilter(recordedDateSql, '>='),
    dateTo: boundFilter(recordedDateSql, '<='),
    hasOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t_transcript', 'transcriptId', alias) })),
    hasUrgentOpenTasks: yesFilter(({ alias }) => ({ where: openTaskLinkedExistsSql('t_transcript', 'transcriptId', alias, { urgentOnly: true }) })),
    projectIds: (value, { alias }) => projectIdListFilter(value, alias),
  },
  relatedNameSearch: ['participants'],
} satisfies ListSqlExtension<'transcript'>
