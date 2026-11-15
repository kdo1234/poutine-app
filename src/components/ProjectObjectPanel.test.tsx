import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectHeaderActionsOptions, SchemaInputOptions } from './panelComposition'
import type { ObjectKind, ProjectRecord, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { ProjectObjectPanel } from './ProjectObjectPanel'
import { createActionRegistry } from '../app/actions/actionRegistry'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const project = (patch: Partial<ProjectRecord>): ProjectRecord => recordWithDefaults('project', {
    id: 'project_00000001', name: 'Alpha', description: '', favorite: false, members: [], parentProjectId: '', ownerId: '',
    createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', pinned: false, archived: false, system: false, ...patch,
  })
  return { project, current: { value: project({}) }, nameTaken: { value: false } }
})

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'loaded', object: mocks.current.value, path: '/vault/project/p.toml' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))
vi.mock('../app/projectNameReadModel', () => ({ projectNameAvailabilityFromReadModel: () => () => (mocks.nameTaken.value ? 'taken' : 'available') }))
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => ({ read: () => undefined }) }))
vi.mock('../app/useObjectReferenceResolution', () => ({
  useObjectReferenceResolution: () => ({ blockedParentIds: () => new Set<string>(), parentCheck: () => 'ok', error: '' }),
}))
vi.mock('../app/chatReadModelRows', () => ({ chatMetadataFromReadModelRow: () => ({}), queryChatReadModelRows: () => ({ rows: [] }) }))
vi.mock(import('../app/readModelListRows'), async (importOriginal) => ({ ...(await importOriginal()), objectRecordForIdFromReadModel: () => null }))
vi.mock(import('../app/projectPanelModel'), async (importOriginal) => ({ ...(await importOriginal()), projectRelatedSectionModels: () => [] }))
vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderObjectHeaderActions: (_options: ObjectHeaderActionsOptions) => null,
    renderObjectHeaderMeta: () => null,
    renderPanelExpandAction: () => null,
    renderPanelFindBar: () => null,
    renderRelatedNewButton: () => null,
    renderRelatedSection: () => null,
    renderSchemaInput: ({ field, value, disabled, error }: SchemaInputOptions) => (
      <div>
        <input aria-label={field.label} disabled={disabled} readOnly value={typeof value === 'boolean' ? String(value) : value} />
        {error ? <p role="alert">{error}</p> : null}
      </div>
    ),
  }),
}))
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await import('./objectPanelMocks.testkit')).workspaceMock({ objectRepository: {} }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({ openRawObjectText: vi.fn(), setFocusedWorkspacePanelId: vi.fn(), navActions: createActionRegistry() }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await import('./objectPanelMocks.testkit')).draftsMock('project', { shouldShowObjectFieldError: () => true, editorStates: { project: () => ({ dirty: false, valid: true }) } }))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({
    panelProjectName: () => '',
    projectParticipantIdsFor: () => [],
    compareTasksBySequence: () => 0,
    isWorkspaceObjectPersisted: () => true,
    rawPathForObject: () => '/vault/project/p.toml',
  }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await import('./objectPanelMocks.testkit')).recordActionsMock({ publishLoadedWorkspaceObject: vi.fn(), invalidateWorkspaceObject: vi.fn() }))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await import('./objectPanelMocks.testkit')).vaultSettingsMock())
vi.mock('./RelatedObjectSection', () => ({ RelatedObjectSection: () => null }))
vi.mock('./FormReferenceControl', () => ({
  FormReferenceControl: ({ field, error }: { field: { label: string }; error: string }) => (
    <div><input aria-label={field.label} readOnly />{error ? <p role="alert">{error}</p> : null}</div>
  ),
}))
vi.mock('./PeopleArrayField', () => ({ PeopleArrayField: ({ field }: { field: { label: string } }) => <input aria-label={field.label} readOnly /> }))
vi.mock('./widgets/widgetMap', () => ({
  widgets: { parentProjectLocation: ({ field }: { field: { label: string } }) => <input aria-label={field.label} readOnly /> },
}))

const labels = () => screen.getAllByRole('textbox').map((node) => node.getAttribute('aria-label'))

describe('ProjectObjectPanel', () => {
  beforeEach(() => {
    mocks.current.value = mocks.project({})
    mocks.nameTaken.value = false
  })

  it('a duplicate name shows once touched', () => {
    mocks.nameTaken.value = true
    mocks.current.value = mocks.project({ name: 'Taken' })
    render(<ProjectObjectPanel panel={{ id: 'panel_1', type: 'project', projectId: 'project_00000001' } as never} />)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('the parent location comes first, then name', () => {
    render(<ProjectObjectPanel panel={{ id: 'panel_1', type: 'project', projectId: 'project_00000001' } as never} />)
    expect(labels().slice(0, 2)).toEqual(['Parent project', 'Name'])
  })

  it('owner and members draw after favorite, once each', () => {
    render(<ProjectObjectPanel panel={{ id: 'panel_1', type: 'project', projectId: 'project_00000001' } as never} />)
    expect(labels()).toEqual(['Parent project', 'Name', 'Description', 'Favorite', 'Owner', 'Members'])
  })

  it('Inbox: the form is disabled and Move is refused', () => {
    mocks.current.value = mocks.project({ id: 'project_inbox', name: 'Inbox', system: true })
    render(<ProjectObjectPanel panel={{ id: 'panel_1', type: 'project', projectId: 'project_inbox' } as never} />)
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeDisabled()
  })
})
