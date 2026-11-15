import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { makePanelIconHelpers } from './panelIconHelpers'
import { createActionRegistry } from './actions/actionRegistry'
import { registerPanelLifecycleActions } from './panelLifecycle'
import { panelMenuActionProviders } from './actions/panelActions'
import { MenuActionRegistryProvider } from '../menu/menuActionRegistry'
import { createMenuActionRegistry } from '../menu/menuActionRegistryModel'
import { menuItemLabel, menuRegistryYaml } from '../menu/menuRegistryYaml.testkit'
import type { RawPanelActionDeps } from './rawObjectTarget'

describe('panelIconHelpers', () => {
  it('renders the registry panel surface in the "..." menu, bound to the registered workspace actions (M1, C14b)', async () => {
    const user = userEvent.setup()
    const setExpandedWorkspacePanelId = vi.fn()
    const closeWorkspacePanel = vi.fn()
    const helpers = makePanelIconHelpers({
      expandedWorkspacePanelId: 'list:tasks',
      setExpandedWorkspacePanelId,
      setFocusedWorkspacePanelId: vi.fn(),
      setObjectContextMenu: vi.fn(),
      setObjectChatMenu: vi.fn(),
      setIdPopover: vi.fn(),
    })
    const registry = createMenuActionRegistry()
    const actions = createActionRegistry()
    registerPanelLifecycleActions(actions, { close: ([id]) => closeWorkspacePanel(id), focus: vi.fn(), replace: vi.fn(), expand: (id) => setExpandedWorkspacePanelId(id) })
    const providers = panelMenuActionProviders({
      workspacePanels: [{ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
      rawTargetDeps: {} as RawPanelActionDeps,
      workspaceReady: true, recordForPanel: vi.fn() as never, vaultId: 'vault_test',
      expandedWorkspacePanelId: 'list:tasks', actions,
    })
    for (const [id, provider] of Object.entries(providers)) registry.register(id, provider)

    render(<MenuActionRegistryProvider registry={registry}>{helpers.renderPanelExpandAction({ id: 'list:tasks' })}</MenuActionRegistryProvider>)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    // Gate (M1): the "..." rows are the panel surface's registry ids with their registry labels.
    const { surfaceIds, labelsFor } = menuRegistryYaml()
    const rows = screen.getAllByRole('menuitem').map((item) => ({ id: item.getAttribute('data-action-id') ?? '', label: menuItemLabel(item) }))
    expect(rows.map((row) => row.id)).toEqual(['expand', 'close'])
    for (const row of rows) {
      expect(surfaceIds('panel')).toContain(row.id)
      expect(labelsFor(row.id)).toContain(row.label)
    }
    await user.click(screen.getByRole('menuitem', { name: 'Restore panel size' }))
    expect(setExpandedWorkspacePanelId).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Close Tab' }))
    expect(closeWorkspacePanel).toHaveBeenCalledWith('list:tasks')
  })
})
