import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { VaultSyncStatus } from '../app/syncStatusStore'
import { SyncStatusIndicator } from './SyncStatusIndicator'

const store = vi.hoisted(() => ({ status: {} as VaultSyncStatus }))
vi.mock(import('../app/syncStatusStore'), async (importOriginal) => ({
  ...(await importOriginal()),
  useVaultSyncStatus: () => store.status,
}))

describe('SyncStatusIndicator', () => {
  it('shows the last sync with per-path detail and opens the Sync panel', () => {
    store.status = { lan: { lastSuccessAt: new Date(Date.now() - 5 * 60_000).toISOString(), peer: 'iPad' } }
    const onOpen = vi.fn()
    render(<SyncStatusIndicator vaultPath="/vault" onOpen={onOpen} />)
    const button = screen.getByRole('button', { name: /Synced 5 minutes ago/ })
    expect(button.getAttribute('data-tooltip')).toBe('LAN: last synced 5 minutes ago with iPad')
    fireEvent.click(button)
    expect(onOpen).toHaveBeenCalled()
  })

  it('shows a persistent error until the path syncs again', () => {
    store.status = { remote: { lastError: 'Authentication failed.', lastErrorAt: new Date().toISOString() } }
    render(<SyncStatusIndicator vaultPath="/vault" onOpen={vi.fn()} />)
    const button = screen.getByRole('button', { name: /Sync error/ })
    expect(button.className).toContain('is-error')
    expect(button.getAttribute('data-tooltip')).toMatch(/Remote: never synced; failed (?:now|.* ago): Authentication failed\./)
  })

  it('renders nothing for a vault that never synced', () => {
    store.status = {}
    const { container } = render(<SyncStatusIndicator vaultPath="/vault" onOpen={vi.fn()} />)
    expect(container.textContent).toBe('')
  })
})
