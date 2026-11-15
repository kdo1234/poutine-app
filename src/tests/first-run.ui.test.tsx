import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { installWorkspaceApi, setupAppTestLifecycle } from '../test/appTestUtils'
import App from '../App'

describe('first run without a vault (desktop)', () => {
  setupAppTestLifecycle()

  it('shows a Create/Open vault call to action instead of a blank main pane', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue({})
    const createVault = vi.fn(async () => ({ ok: true as const, path: '/vault' }))
    Object.assign(api, { createVault, defaultNewVaultLocation: vi.fn(async () => ({ path: '/Users/me/Documents/Poutine', why: null })) })
    render(<App />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    // Test builds seed one chat tab; the first-run pane shows once no tabs are open.
    const closeTab = await screen.findByRole('button', { name: /^close tab chat$/i })
    act(() => closeTab.click())
    await waitFor(() => expect(screen.queryByRole('button', { name: /^close tab chat$/i })).not.toBeInTheDocument())

    const emptyState = await screen.findByRole('region', { name: /no vault open/i })
    expect(emptyState).toHaveTextContent('/Users/me/Documents/Poutine')
    act(() => {
      screen.getByRole('button', { name: /^create vault$/i }).click()
    })
    await waitFor(() => expect(createVault).toHaveBeenCalledWith({ location: 'default' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: /no vault open/i })).not.toBeInTheDocument())
  })
})
