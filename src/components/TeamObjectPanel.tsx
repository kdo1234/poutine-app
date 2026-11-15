import { makeGenericSchemaObjectPanel } from './GenericSchemaObjectPanel'
import { useTeamGraphErrors } from './widgets/useTeamGraphErrors'

/** Team detail panel: the kind's form, plus the sub-team graph's errors. Teams are grouping only, with no vault access. */
export const TeamObjectPanel = makeGenericSchemaObjectPanel('team', { useRecordErrors: useTeamGraphErrors })
