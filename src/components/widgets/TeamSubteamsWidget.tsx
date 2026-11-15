import { Suspense, type ReactNode } from 'react'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../../app/contexts/VaultRecordsHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { queryTeamReferenceRows, selectedTeamReferences, subteamPickerCandidates, teamReferenceLabel, teamReferencesFromRows } from '../../app/teamReferences'
import { unresolvedReferenceMessage } from '../../domain/referenceDraft'
import { MultiObjectReferenceInput } from '../lazyFieldInputs'
import { finishFieldUndoSession } from '../../app/fieldUndoSession'
import { useTeamGraphErrors } from './useTeamGraphErrors'
import type { WidgetProps } from './widgetTypes'
import { openObjectAction } from '../../app/actions/objectActions'

/** Sub-teams: options come from the read model and never include a team
 *  that would make this one contain itself; the save path re-checks. It reads and patches
 *  its own draft, so `value` and `onChange` are unused. */
export default function TeamSubteamsWidget({ record, errorKey, disabled }: WidgetProps<'team'>): ReactNode {
  const { draftField, patchDraft, markObjectFieldTouched } = useVaultDrafts()
  const { records } = useVaultRecords()
  const readModel = useReadModelView()
  const { navActions } = useNavigation()
  // Text typed in the picker and never picked: a draft field, so it shows as unresolved and blocks the save (KIND-3).
  const query = draftField<string>(record.id, 'subteamsInput', '')
  const setQuery = (next: string) => patchDraft(record.id, 'subteamsInput', next)
  const ids = draftField<string[]>(record.id, 'subteams', record.subteams ?? [])
  const rows = queryTeamReferenceRows(readModel, query)
  // Until the team edges arrive, and when that read fails, no candidate is offered (one could close a cycle).
  const edges = readModel.state('teamSubteamEdges', {})
  const candidates = edges.status === 'success' ? subteamPickerCandidates(record.id, ids, rows, edges.data ?? []) : []
  const error = useTeamGraphErrors({ record, records: records.team }).subteams || (query.trim() ? unresolvedReferenceMessage('team', query) : '')
  const setIds = (next: string[]) => {
    markObjectFieldTouched(errorKey, 'subteams')
    patchDraft(record.id, 'subteams', [...new Set(next)])
  }
  return (
    <Suspense fallback={null}>
      <MultiObjectReferenceInput
        label="Sub-teams"
        kind="team"
        emptyLabel="Add sub-teams"
        placeholder=""
        selectedReferences={selectedTeamReferences(ids, (id) => teamReferenceLabel(readModel, id))}
        options={teamReferencesFromRows(candidates)}
        query={query}
        disabled={disabled}
        error={error}
        onQueryChange={setQuery}
        onBlur={() => finishFieldUndoSession(record.id)}
        onAdd={(reference) => {
          setIds([...ids, reference.id])
          setQuery('')
        }}
        onRemove={(reference) => setIds(ids.filter((id) => id !== reference.id))}
        onOpen={(reference, mode) => openObjectAction(navActions, { kind: 'team', id: reference.id }, mode)}
      />
    </Suspense>
  )
}
