import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MenuActionRegistryProvider } from '../menu/menuActionRegistry'
import { createMenuActionRegistry } from '../menu/menuActionRegistryModel'
import { PanelMoreMenu } from './PanelMoreMenu'

describe('PanelMoreMenu', () => {
  it('draws nothing while no feature has registered a panel action', () => {
    const { container } = render(<MenuActionRegistryProvider registry={createMenuActionRegistry()}><PanelMoreMenu panelId="list:tasks" /></MenuActionRegistryProvider>)
    expect(container.innerHTML).toBe('')
  })

  it('offers the More actions menu once a panel action is registered', async () => {
    const registry = createMenuActionRegistry()
    const run = vi.fn()
    registry.register('close', () => ({ run }))
    render(<MenuActionRegistryProvider registry={registry}><PanelMoreMenu panelId="list:tasks" /></MenuActionRegistryProvider>)
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Close Tab' }))
    expect(run).toHaveBeenCalledTimes(1)
  })
})
