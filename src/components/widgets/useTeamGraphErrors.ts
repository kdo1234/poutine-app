import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { teamRecordFieldErrors } from '../../domain/teamValidation'
import type { TeamRecord } from '../../domain/types'

/** The team's errors over the read model's whole team graph (READ-1), not only the loaded
 *  teams: a sub-team edit that closes a cycle through a team this window never loaded is
 *  caught; while the graph is not there a sub-team edit waits (READ-2). */
export function useTeamGraphErrors({ record, records }: { record: TeamRecord; records: ReadonlyArray<TeamRecord> }): Record<string, string> {
  const { draftField } = useVaultDrafts()
  const edges = useReadModelView().state('teamSubteamEdges', {})
  return teamRecordFieldErrors(record, records, draftField, edges.status === 'success' ? edges.data ?? [] : null)
}
