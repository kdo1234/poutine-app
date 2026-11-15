import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'

// renderSchemaInput hands the lazy SchemaFieldInput one shared set of props on both the textarea branch
// and the single-line branch (DUP-AUDIT-2): this pins each shared prop's exact value on both.


type SharedInputProps = Record<string, unknown>
const shared: SharedInputProps[] = []
vi.mock('./lazyFieldInputs', () => ({
  MultiObjectReferenceInput: (props: SharedInputProps) => { shared.push(props); return null },
  SchemaFieldInput: (props: SharedInputProps) => { shared.push(props); return null },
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

const { useObjectFieldRenderers } = await import('./useObjectFieldRenderers')

const allFields = Object.values(objectSchemas).flatMap((schema) => schema.fields as readonly ObjectFieldSchema[])
const textareaField = allFields.find((field) => field.ui.control === 'textarea' && (field.type === 'string' || field.type === 'text') && !field.references) as ObjectFieldSchema
const lineField = allFields.find((field) => field.ui.control === 'text' && field.type === 'string' && !field.references) as ObjectFieldSchema

function RenderedInput({ field, value }: { field: ObjectFieldSchema; value: string }) {
  const { renderSchemaInput } = useObjectFieldRenderers({
    workspaceReady: false,
    referenceSearches: { forKind: () => undefined, labelForId: (_kind: string, id: string) => id } as never,
    loadReferencedObject: vi.fn(),
    expandedTextareas: {},
    setExpandedTextareas: vi.fn(),
    dictationButton: () => null,
    openPersonPanel: vi.fn(),
    chooseReferenceDraftValue: async () => '',
  })
  return renderSchemaInput({
    field, value, dictationId: 'dict-1', dictationLabel: 'Dictate', onChange: vi.fn(), sessionKey: 'session-1',
    error: 'Bad value', placeholder: 'Type here', displayLabel: 'Shown label', fullWidth: true, inline: true, autoFocus: true,
  })
}

describe('renderSchemaInput passes the shared props on both input branches', () => {
  beforeEach(() => { shared.length = 0 })

  it.each([
    ['textarea', () => textareaField],
    ['single line', () => lineField],
  ])('the %s branch gets the same label, placeholder, error, session key and popup key', (_name, pick) => {
    const field = pick()
    render(<RenderedInput field={field} value="hello" />)
    expect(shared).toHaveLength(1)
    expect(shared[0]).toMatchObject({
      field,
      value: 'hello',
      disabled: true,
      invalid: true,
      error: 'Bad value',
      inline: true,
      fullWidth: true,
      autoFocus: true,
      displayLabel: 'Shown label',
      placeholder: 'Type here',
      popupPersistKey: 'schema:dict-1',
      draftSessionKey: 'session-1',
    })
  })

  it('only the textarea branch carries the expand state; only the line branch carries the reference error', () => {
    render(<RenderedInput field={textareaField} value="a" />)
    render(<RenderedInput field={lineField} value="b" />)
    expect(shared[0]?.textareaExpanded).toBe(false)
    expect('unresolvedError' in (shared[0] ?? {})).toBe(false)
    expect(shared[1]?.unresolvedError).toBe('')
    expect('textareaExpanded' in (shared[1] ?? {})).toBe(false)
  })
})
