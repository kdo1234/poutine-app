import { describe, expect, it } from 'vitest'
import { conflictVaultForWindow } from './lanSyncConflictVault'
import { VaultMountRegistry } from './vaultMountRegistry'

function deps(mounts: VaultMountRegistry, trusted: string[]) {
  return {
    assertTrustedVaultRoot: async (root: string) => {
      const real = root.replace(/^\/var\//u, '/private/var/').replace(/\/+$/u, '')
      if (!trusted.includes(real)) throw new Error('Vault path is not trusted by this app session.')
      return real
    },
    mountedWindowIds: (root: string) => mounts.subscriberIds(root),
  }
}

describe('conflictVaultForWindow — the vault a sync-conflict IPC call addresses', () => {
  const primary = '/private/var/vaults/Home'
  const work = '/private/var/vaults/Work'

  it('routes a call to a vault mounted beside the window\'s primary, not to the primary', async () => {
    const mounts = new VaultMountRegistry()
    mounts.mount(primary, 1)
    mounts.mount(work, 1)
    await expect(conflictVaultForWindow({ root: '/var/vaults/Work/' }, 1, deps(mounts, [primary, work]))).resolves.toBe(work)
    await expect(conflictVaultForWindow({ root: primary, id: 'x' }, 1, deps(mounts, [primary, work]))).resolves.toBe(primary)
  })

  it('refuses a call that names no vault', async () => {
    const mounts = new VaultMountRegistry()
    mounts.mount(primary, 1)
    await expect(conflictVaultForWindow({ id: 'x' }, 1, deps(mounts, [primary]))).rejects.toThrow('root is required')
    await expect(conflictVaultForWindow(undefined, 1, deps(mounts, [primary]))).rejects.toThrow('root is required')
  })

  it('refuses a vault only another window mounted, and a root main does not trust (SEC-1)', async () => {
    const mounts = new VaultMountRegistry()
    mounts.mount(primary, 1)
    mounts.mount(work, 2)
    await expect(conflictVaultForWindow({ root: work }, 1, deps(mounts, [primary, work]))).rejects.toThrow('not mounted in this window')
    await expect(conflictVaultForWindow({ root: '/private/var/vaults/Other' }, 1, deps(mounts, [primary, work]))).rejects.toThrow('not trusted')
  })
})
