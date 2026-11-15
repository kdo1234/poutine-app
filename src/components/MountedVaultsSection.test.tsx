import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { MountedVaultsController } from '../app/useMountedVaultsController'
import { singleVaultRowScope, vaultBadgeFor } from '../app/vaultRowScope'
import { MountedVaultsNotice, MountedVaultsSection } from './MountedVaultsSection'
import { recordSyncStatusEvent, resetSyncStatusStoreForTests } from '../app/syncStatusStore'
import { at } from '../test/at';

function controller(overrides: Partial<MountedVaultsController> = {}): MountedVaultsController {
  return {
    mounted: [
      { vaultId: 'vault_personal', name: 'Personal', path: '/v/Personal', primary: true, status: 'ready', badge: vaultBadgeFor('vault_personal', 'Personal'), errors: [] },
      { vaultId: 'vault_work', name: 'Work', path: '/v/Work', primary: false, status: 'ready', badge: vaultBadgeFor('vault_work', 'Work'), errors: [] },
    ],
    known: [{ vaultId: 'vault_family', name: 'Family', path: '/v/Family' }],
    canChooseFolder: true,
    busy: false,
    notice: '',
    pendingCopy: null,
    notePrimaryCopy: vi.fn(),
    rowScope: singleVaultRowScope,
    mountPath: vi.fn(async () => {}),
    chooseAndMount: vi.fn(async () => {}),
    confirmCopy: vi.fn(async () => {}),
    dismissCopy: vi.fn(),
    dismissNotice: vi.fn(),
    unmount: vi.fn(async () => {}),
    makePrimary: vi.fn(async () => {}),
    openInVault: vi.fn(),
    createInVault: vi.fn(),
    vaultFilters: {}, vaultFilterFor: () => '',
    setVaultFilter: vi.fn(),
    runtime: () => null,
    ...overrides,
  }
}

describe('MountedVaultsSection (M2 mount manager: iPhone, iPad, desktop settings)', () => {
  it('lists mounted vaults (primary first) and known vaults with their actions', () => {
    const vaults = controller()
    render(<MountedVaultsSection controller={vaults} />)
    const mounted = screen.getByRole('list', { name: 'Mounted vaults' })
    const rows = within(mounted).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Personal'), expect.stringContaining('Work')])
    expect(at(rows, 0).textContent).toContain('Primary')

    fireEvent.click(within(at(rows, 1)).getByRole('button', { name: 'Unmount Work' }))
    expect(vaults.unmount).toHaveBeenCalledWith('vault_work')
    fireEvent.click(within(at(rows, 1)).getByRole('button', { name: 'Make Work primary' }))
    expect(vaults.makePrimary).toHaveBeenCalledWith('vault_work')

    fireEvent.click(screen.getByRole('button', { name: 'Mount Family' }))
    expect(vaults.mountPath).toHaveBeenCalledWith('/v/Family')
    fireEvent.click(screen.getByRole('button', { name: 'Mount another vault…' }))
    expect(vaults.chooseAndMount).toHaveBeenCalled()
  })

  it('shows each mounted vault’s own sync status', () => {
    resetSyncStatusStoreForTests()
    render(<MountedVaultsSection controller={controller()} />)
    act(() => { recordSyncStatusEvent({ kind: 'sync_complete', status: 'complete', repoPath: '/v/Work', device: { id: 'd1', name: 'iPad' } }) })
    const rows = within(screen.getByRole('list', { name: 'Mounted vaults' })).getAllByRole('listitem')
    expect(at(rows, 1).textContent).toContain('Synced')
    expect(at(rows, 0).textContent).not.toContain('Synced')
    resetSyncStatusStoreForTests()
  })

  it('asks to pick a folder again when its remembered access went stale (iOS)', () => {
    const vaults = controller({ known: [{ vaultId: 'vault_family', name: 'Family', path: '/v/Family', needsRepick: true }] })
    render(<MountedVaultsSection controller={vaults} />)
    expect(screen.queryByRole('button', { name: 'Mount Family' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pick Family again' }))
    expect(vaults.chooseAndMount).toHaveBeenCalled()
  })

  it('asks before giving a copied vault its own identity', () => {
    const vaults = controller({ pendingCopy: { path: '/copies/Work', originalPath: '/v/Work', name: 'Work' } })
    render(<MountedVaultsNotice controller={vaults} />)
    expect(screen.getByRole('alert').textContent).toContain('/v/Work')
    fireEvent.click(screen.getByRole('button', { name: 'Give the copy its own identity' }))
    expect(vaults.confirmCopy).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(vaults.dismissCopy).toHaveBeenCalled()
  })

  it('asks the same for the window’s own vault when it is a copy (opening it, not mounting both)', () => {
    const vaults = controller({ pendingCopy: { path: '/copies/Work', originalPath: '/v/Work', name: 'Work', primary: true } })
    render(<MountedVaultsNotice controller={vaults} />)
    expect(screen.getByRole('alert', { name: 'Copied vault' }).textContent).toContain('Opening it needs the copy to get its own identity')
    fireEvent.click(screen.getByRole('button', { name: 'Give the copy its own identity' }))
    expect(vaults.confirmCopy).toHaveBeenCalled()
  })

  it('shows a mount error until dismissed', () => {
    const vaults = controller({ notice: 'Unable to mount Work: not trusted' })
    render(<MountedVaultsNotice controller={vaults} />)
    expect(screen.getByRole('status').textContent).toContain('not trusted')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(vaults.dismissNotice).toHaveBeenCalled()
  })
})
