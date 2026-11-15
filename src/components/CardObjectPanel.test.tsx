import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { CardObjectPanel } from './CardObjectPanel'
import { createActionRegistry } from '../app/actions/actionRegistry'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const card = recordWithDefaults('card', {
    id: 'card_00000001',
    front: 'What is a monad?',
    back: 'A monoid in the category of endofunctors',
    dueDate: '2026-06-02',
    tags: ['math'],
    intervalDays: 3,
    repetitions: 2,
    lapses: 1,
    fsrsStability: 4.2,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  })
  return { card }
})

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'loaded', object: mocks.card, path: '/vault/card/card_00000001.toml' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await import('./objectPanelMocks.testkit')).panelKitMock())

vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await import('./objectPanelMocks.testkit')).workspaceMock())

vi.mock('../app/actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => vi.fn() }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({
    openChatPanelAtMessage: vi.fn(),
    openRawObjectText: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    navActions: createActionRegistry(),
  }),
}))

vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await import('./objectPanelMocks.testkit')).draftsMock('card'))

vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({
    byId: { card: new Map([[mocks.card.id, mocks.card]]) },
    rawPathForObject: vi.fn(() => '/vault/card/card_00000001.toml'),
    isWorkspaceObjectPersisted: vi.fn(() => true),
  }),
}))

vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await import('./objectPanelMocks.testkit')).recordActionsMock())

vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await import('./objectPanelMocks.testkit')).vaultSettingsMock())

vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('./FormTagsControl', () => ({ FormTagsControl: ({ field }: { field: { label: string } }) => <div data-testid="tags-control">{field.label}</div> }))

const panel = { id: 'panel_1', type: 'card', cardId: 'card_00000001' } as const

describe('CardObjectPanel form', () => {
  it('Card back is focusable by its aria-label', () => {
    render(<CardObjectPanel panel={panel as never} />)
    const back = screen.getByLabelText('Card back')
    back.focus()
    expect(document.activeElement).toBe(back)
  })

  it('tags draw once', () => {
    render(<CardObjectPanel panel={panel as never} />)
    expect(screen.getAllByTestId('tags-control')).toHaveLength(1)
  })

  it('no schedule field shows', () => {
    render(<CardObjectPanel panel={panel as never} />)
    expect((screen.getByLabelText('Card front') as HTMLInputElement).value).toBe('What is a monad?')
    for (const label of ['Interval days', 'Repetitions', 'Lapses', 'Stability', 'Source', 'Review log']) expect(screen.queryByLabelText(label)).toBeNull()
    expect(screen.getAllByRole('textbox').map((box) => box.getAttribute('aria-label'))).toEqual(['Card front', 'Card back', 'Due', 'Suspended', 'Buried until', 'Source anchor'])
  })
})
