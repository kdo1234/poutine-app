import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import type { TaskRecord, TeamRecord } from '../domain/types'
import { objectSchemas } from '../domain/objectSchemas'

// The field-input contract: a reference-list input or a code-hook field forwards blur, so the field's
// undo session ends there (FR75). Each field below renders the shared input; it must hand it an onBlur
// that ends the session of the object it edits.

const finish = vi.fn()
vi.mock('../app/fieldUndoSession', () => ({ finishFieldUndoSession: (key?: string) => finish(key) }))

type SharedInputProps = { onBlur?: () => void }
const shared: SharedInputProps[] = []
vi.mock('./lazyFieldInputs', () => ({
  MultiObjectReferenceInput: (props: SharedInputProps) => { shared.push(props); return null },
  SchemaFieldInput: () => null,
}))

const draftField = <T,>(_id: string, _field: string, fallback: T): T => fallback
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ draftField, patchDraft: vi.fn(), markObjectFieldTouched: vi.fn() }),
}))
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecordPanelHelpers: () => ({ taskEditorDraft: () => ({ assigneeTeams: [] }) }),
  useVaultRecords: () => ({ records: { team: [] } }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ updateTaskDraft: vi.fn() }) }))
vi.mock('../app/contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personCurrentId: (id: string) => id }) }))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultSettings: {} }) }))
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => ({ state: () => ({ status: 'loading' }) }) }))
vi.mock('../app/taskTeamAssignment', () => ({ taskClaimDraftPatch: () => null }))
vi.mock('../app/teamReferences', () => ({
  queryTeamReferenceRows: () => [],
  selectedTeamReferences: () => [],
  subteamPickerCandidates: () => [],
  teamReferenceLabel: (_readModel: unknown, id: string) => id,
  teamReferencesFromRows: () => [],
}))
vi.mock('../app/useObjectReferenceResolution', () => ({ useObjectReferenceResolution: () => ({ forKind: () => ({ labelFor: (id: string) => id }) }) }))
vi.mock('../app/referenceOptionSearch', () => ({ referenceSearchesFor: () => ({ forKind: () => undefined }) }))
vi.mock('./widgets/useTeamGraphErrors', () => ({ useTeamGraphErrors: () => ({ subteams: '' }) }))

const { TaskTeamsField } = await import('./TaskTeamsField')
const { FormReferenceListControl } = await import('./FormReferenceListControl')
const { default: TeamSubteamsWidget } = await import('./widgets/TeamSubteamsWidget')
const { useObjectFieldRenderers } = await import('./useObjectFieldRenderers')

const task = { id: 'task_1' } as TaskRecord
const team = { id: 'team_1', subteams: [] } as unknown as TeamRecord
const listField = objectSchemas.task.fields.find((field) => field.references === 'team') as ObjectFieldSchema

function RenderedPeopleInput() {
  const { renderPeopleObjectReferenceInput } = useObjectFieldRenderers({
    workspaceReady: true,
    referenceSearches: { forKind: () => undefined } as never,
    loadReferencedObject: vi.fn(),
    expandedTextareas: {},
    setExpandedTextareas: vi.fn(),
    dictationButton: () => null,
    openPersonPanel: vi.fn(),
    chooseReferenceDraftValue: async () => '',
  })
  return renderPeopleObjectReferenceInput({
    label: 'People', emptyLabel: 'People', dictationId: 'd', dictationLabel: 'd', items: [], inputValue: '',
    onInputChange: vi.fn(), onDictation: vi.fn(), onAdd: vi.fn(), onRemove: vi.fn(), onBlur: () => finish('people'),
  })
}

describe('field-input contract: blur reaches the shared reference input', () => {
  beforeEach(() => {
    shared.length = 0
    finish.mockClear()
  })

  it.each([
    ['TaskTeamsField', () => <TaskTeamsField task={task} disabled={false} />, 'task_1'],
    ['FormReferenceListControl', () => <FormReferenceListControl recordId="task_1" errorKey="task:task_1" field={listField} value={[]} error="" disabled={false} onChange={vi.fn()} />, 'task_1'],
    ['TeamSubteamsWidget', () => <TeamSubteamsWidget kind="team" record={team} recordId="team_1" errorKey="team:team_1" field={listField} fields={[]} value={[]} error="" disabled={false} onChange={vi.fn()} />, 'team_1'],
    ['renderPeopleObjectReferenceInput', () => <RenderedPeopleInput />, 'people'],
  ])('%s ends the field undo session on blur', (_name, element, key) => {
    render(element())
    expect(shared).toHaveLength(1)
    const onBlur = shared[0]?.onBlur
    expect(onBlur).toBeTypeOf('function')
    onBlur?.()
    expect(finish).toHaveBeenCalledWith(key)
  })
})
