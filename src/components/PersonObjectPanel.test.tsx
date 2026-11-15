import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SchemaInputOptions } from './panelComposition'
import type { ObjectKind, PersonRecord, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { PersonObjectPanel } from './PersonObjectPanel'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const person = (external: PersonRecord['external']): PersonRecord => recordWithDefaults('person', {
    id: 'person_00000001',
    firstName: 'Alex',
    lastName: 'Morgan',
    favorite: false,
    external,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  })
  return {
    person,
    lazyState: { current: { status: 'loading' } as { status: string; object?: PersonRecord } },
    patchDrafts: vi.fn(),
    markTouched: vi.fn(),
    save: vi.fn(),
  }
})

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => mocks.lazyState.current as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderObjectHeaderActions: () => null,
    renderObjectHeaderMeta: () => null,
    renderPanelExpandAction: () => null,
    renderPanelFindBar: () => null,
    renderSchemaInput: ({ field, value, disabled, onChange }: SchemaInputOptions) => (
      <input aria-label={field.label} disabled={disabled} value={String(value)} onChange={(event) => onChange?.(event.target.value)} />
    ),
  }),
}))
vi.mock('../app/contexts/WorkspaceContextHooks', () => ({ useWorkspace: () => ({ relatedFilters: { get: () => ({}) } }) }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ setFocusedWorkspacePanelId: () => undefined }) }))
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({
    patchDrafts: mocks.patchDrafts,
    markObjectFieldTouched: mocks.markTouched,
    draftField: <T,>(_key: string, _field: string, fallback: T) => fallback,
    editorStates: { person: () => ({ dirty: false, valid: true }) },
    shouldShowObjectFieldError: () => false,
    objectSaveErrors: {},
  }),
}))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({ isWorkspaceObjectPersisted: () => true, panelPersonName: () => '', rawPathForObject: () => '', personPanelId: (id: string) => id }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ crud: { save: mocks.save } }) }))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({ vaultSettings: { currentUserId: '' }, workspaceReady: true }),
}))
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => ({}) }))
vi.mock('../app/personReferenceReadModel', () => ({ personSummaryForIdFromReadModel: () => null }))
vi.mock(import('../app/personPanelModel'), async (importOriginal) => ({
  ...(await importOriginal()),
  personRelatedSectionModels: () => [],
}))
vi.mock('./widgets/PersonContactWidget', () => ({ default: () => <div data-testid="person-contact" /> }))

const panel = { id: 'panel_1', type: 'person', personId: 'person_00000001' } as never

describe('PersonObjectPanel form', () => {
  beforeEach(() => {
    mocks.patchDrafts.mockReset()
    mocks.markTouched.mockReset()
    mocks.save.mockReset()
  })

  it('managed names are disabled and the others are not', () => {
    mocks.lazyState.current = { status: 'loaded', object: mocks.person({ source: 'directory', managedFields: ['firstName'] }) }
    render(<PersonObjectPanel panel={panel} />)
    expect(screen.getByLabelText('First')).toBeDisabled()
    expect(screen.getByLabelText('Last')).toBeEnabled()
  })

  it("an unmanaged person's names are editable", () => {
    mocks.lazyState.current = { status: 'loaded', object: mocks.person({}) }
    render(<PersonObjectPanel panel={panel} />)
    expect(screen.getByLabelText('First')).toBeEnabled()
    expect(screen.getByLabelText('Last')).toBeEnabled()
  })

  it('contact draws once, after favorite', () => {
    mocks.lazyState.current = { status: 'loaded', object: mocks.person({}) }
    render(<PersonObjectPanel panel={panel} />)
    const contact = screen.getByTestId('person-contact')
    const favorite = screen.getByLabelText('Favorite')
    expect(favorite.compareDocumentPosition(contact)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('editing First patches only firstName', async () => {
    mocks.lazyState.current = { status: 'loaded', object: mocks.person({}) }
    render(<PersonObjectPanel panel={panel} />)
    await userEvent.setup().type(screen.getByLabelText('First'), 'x')
    expect(mocks.patchDrafts).toHaveBeenCalledTimes(1)
    expect(mocks.patchDrafts.mock.calls[0]?.[1]).toEqual({ firstName: expect.stringMatching(/x$/u) })
    expect(mocks.markTouched).toHaveBeenCalledWith(expect.any(String), 'firstName')
  })

  it('a saved person whose record has not loaded cannot be edited or saved with empty names', async () => {
    mocks.lazyState.current = { status: 'loading' }
    render(<PersonObjectPanel panel={panel} />)
    const first = screen.getByLabelText('First')
    expect(first).toBeDisabled()
    expect(screen.getByLabelText('Last')).toBeDisabled()
    await userEvent.setup().type(first, 'x{Enter}')
    expect(mocks.patchDrafts).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })
})
