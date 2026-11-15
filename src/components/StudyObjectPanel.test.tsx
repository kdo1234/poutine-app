import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { studyIdForSlug } from '../learn/domain/studyIds'
import { StudyObjectPanel } from './StudyObjectPanel'
import { objectActionSpies } from '../test/objectActions.testkit'

const spies = objectActionSpies()
const mocks = vi.hoisted(() => ({
  saveObjectMutation: vi.fn(),
}))

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'missing', path: '/vault/study/none.toml', error: 'missing' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))
vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await import('./objectPanelMocks.testkit')).panelKitMock())
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await import('./objectPanelMocks.testkit')).workspaceMock())
vi.mock('../app/actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => vi.fn() }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({ openRawObjectText: vi.fn(), setFocusedWorkspacePanelId: vi.fn(), navActions: spies.navActions }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await import('./objectPanelMocks.testkit')).draftsMock('study'))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({ byId: { study: new Map() }, rawPathForObject: vi.fn(() => ''), isWorkspaceObjectPersisted: vi.fn(() => false) }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await import('./objectPanelMocks.testkit')).recordActionsMock({ saveObjectMutation: mocks.saveObjectMutation, studySaveNotebook: vi.fn() }))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await import('./objectPanelMocks.testkit')).vaultSettingsMock())
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../learn/pack/learnPackStore.ts', () => ({
  useLearnPack: () => ({
    pack: { concepts: [{ id: 'scaled-dot-product', title: 'Scaled dot product' }, { id: 'softmax', title: 'Softmax' }] },
    error: null,
    retry: vi.fn(),
  }),
}))
vi.mock('../learn/hooks/useLearnCardRows', () => ({ useLearnCardRowsBySlug: () => new Map() }))
vi.mock('../learn/hooks/useQuickCheckFlow', () => ({ useQuickCheckFlow: () => ({ pending: null, start: vi.fn(), complete: vi.fn(), cancel: vi.fn() }) }))
vi.mock('../learn/hooks/useLearnActions', () => ({ useLearnActions: () => ({ markKnown: vi.fn(), completeProject: vi.fn() }) }))
vi.mock('../learn/kernel/kernelClient', () => ({ getKernelClient: () => ({}) }))
vi.mock('../learn/components/ConceptWarmUp', () => ({ ConceptWarmUp: () => null }))
vi.mock('../learn/components/ConceptView', () => ({
  ConceptView: ({ concept, onNavigateConcept }: { concept: { title: string }; onNavigateConcept: (id: string) => void }) => (
    <div>
      <h2>{concept.title}</h2>
      <button type="button" onClick={() => onNavigateConcept('softmax')}>Next concept</button>
    </div>
  ),
}))

const panel = { id: 'panel_1', type: 'study', studyId: studyIdForSlug('scaled-dot-product') } as const

describe('StudyObjectPanel browsing', () => {
  it('shows a concept that has no study record yet, from the pack', () => {
    render(<StudyObjectPanel panel={panel as never} />)
    expect(screen.getByRole('heading').textContent).toBe('Scaled dot product')
  })

  it('opens the next concept without creating a study record', () => {
    render(<StudyObjectPanel panel={panel as never} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next concept' }))
    expect(spies.open).toHaveBeenCalledWith({ kind: 'study', id: studyIdForSlug('softmax') })
    expect(mocks.saveObjectMutation).not.toHaveBeenCalled()
  })
})
