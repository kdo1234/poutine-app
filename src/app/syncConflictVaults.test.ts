// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { syncConflictVaults } from './syncConflictVaults'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { vaultBadgeFor } from './vaultRowScope'

describe('syncConflictVaults — the vaults whose conflict inboxes a window shows', () => {
  it('is every mounted vault that is open, primary first; a booting one is not asked yet (IN13)', () => {
    const entry = (vaultId: string, name: string, path: string, primary: boolean, status: 'ready' | 'booting' = 'ready') => ({ vaultId, name, path, primary, status, badge: vaultBadgeFor(vaultId, name), errors: [] })
    expect(syncConflictVaults([entry('vault_home', 'Home', '/home', true), entry('vault_work', 'Work', '/work', false)], '/home')).toEqual([
      { vaultId: 'vault_home', name: 'Home', path: '/home' },
      { vaultId: 'vault_work', name: 'Work', path: '/work' },
    ])
    expect(syncConflictVaults([entry('vault_home', 'Home', '/home', true, 'booting'), entry('vault_work', 'Work', '/work', false)], '/home')).toEqual([
      { vaultId: 'vault_work', name: 'Work', path: '/work' },
    ])
    // The primary's watch has mounted the folder; the device index may still be catching up.
    expect(syncConflictVaults([entry('vault_home', 'Home', '/home', true, 'booting')], '/home', true)).toEqual([
      { vaultId: 'vault_home', name: 'Home', path: '/home' },
    ])
    expect(syncConflictVaults([entry('vault_home', 'Home', '/home', true, 'booting')], '/home', false)).toEqual([])
    // In an app shell, a window with no vault open asks nothing, whatever its path says.
    expect(syncConflictVaults([], '/Users/someone/Documents/Poutine')).toEqual([])
  })

  it('is the open vault alone outside an app shell, and nothing without a vault', () => {
    expect(syncConflictVaults(null, '/vaults/Home')).toEqual([{ vaultId: '', name: 'Home', path: '/vaults/Home' }])
    expect(syncConflictVaults(null, noVaultSelectedLabel)).toEqual([])
  })
})
