import { Suspense, type ReactNode } from 'react'
import { Hand } from 'lucide-react'
import { MultiObjectReferenceInput } from './lazyFieldInputs'
import { finishFieldUndoSession } from '../app/fieldUndoSession'
import { TextButton } from './TextButton'
import { unresolvedReferenceMessage } from '../domain/referenceDraft'
import type { TaskRecord } from '../domain/types'
import { useVaultRecordPanelHelpers } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { taskClaimDraftPatch } from '../app/taskTeamAssignment'
import { queryTeamReferenceRows, selectedTeamReferences, teamReferenceLabel, teamReferencesFromRows } from '../app/teamReferences'
import { useReadModelView } from '../app/readModel/hooks'
import { openObjectAction } from '../app/actions/objectActions'

/** Teams that own a task (next to the people assignees) plus Claim: anyone
 *  can take a team's task — they join the assignees and the team stays. */
export function TaskTeamsField({ task, disabled }: { task: TaskRecord; disabled: boolean }): ReactNode {
  const { taskEditorDraft } = useVaultRecordPanelHelpers()
  const { updateTaskDraft } = useRecordActions()
  const { personCurrentId } = useReferences()
  const { vaultSettings } = useVaultSettings()
  const { markObjectFieldTouched, draftField, patchDraft } = useVaultDrafts()
  const readModel = useReadModelView()
  const { navActions } = useNavigation()
  // Text typed in the picker and never picked: a draft field, so it shows as unresolved and blocks the save (KIND-3).
  const query = draftField<string>(task.id, 'assigneeTeamsInput', '')
  const setQuery = (next: string) => patchDraft(task.id, 'assigneeTeamsInput', next)
  const draft = taskEditorDraft(task)
  const ids = draft.assigneeTeams ?? []
  const objectKey = `task:${task.id}`
  const setIds = (next: string[]) => {
    markObjectFieldTouched(objectKey, 'assigneeTeams')
    updateTaskDraft(task, { assigneeTeams: [...new Set(next)] })
  }
  const claim = taskClaimDraftPatch(draft, personCurrentId(vaultSettings.currentUserId ?? ''))
  return (
    <>
      <Suspense fallback={null}>
        <MultiObjectReferenceInput
          label="Teams"
          kind="team"
          emptyLabel="Team"
          placeholder=""
          selectedReferences={selectedTeamReferences(ids, (id) => teamReferenceLabel(readModel, id))}
          options={teamReferencesFromRows(queryTeamReferenceRows(readModel, query))}
          query={query}
          disabled={disabled}
          error={query.trim() ? unresolvedReferenceMessage('team', query) : undefined}
          onQueryChange={setQuery}
          onBlur={() => finishFieldUndoSession(task.id)}
          onAdd={(reference) => {
            setIds([...ids, reference.id])
            setQuery('')
          }}
          onRemove={(reference) => setIds(ids.filter((id) => id !== reference.id))}
          onOpen={(reference, mode) => openObjectAction(navActions, { kind: 'team', id: reference.id }, mode)}
        />
      </Suspense>
      {claim ? (
        <TextButton
          icon={<Hand size={14} />}
          disabled={disabled}
          title="Add yourself as an assignee; the team keeps the task"
          onClick={() => {
            markObjectFieldTouched(objectKey, 'assignees')
            updateTaskDraft(task, claim)
          }}
        >
          Claim
        </TextButton>
      ) : null}
    </>
  )
}
