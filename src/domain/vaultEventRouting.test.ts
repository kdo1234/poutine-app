import { describe, expect, it } from 'vitest'
import { canonicalVaultRoot, routeVaultEvent, sameVaultRoot, vaultEventTargetsVault } from './vaultEventRouting'

describe('canonicalVaultRoot', () => {
  it('strips trailing separators, duplicate separators and dot segments', () => {
    expect(canonicalVaultRoot('/Users/me/Vault/')).toBe('/Users/me/Vault')
    expect(canonicalVaultRoot('  /Users//me/./Vault//  ')).toBe('/Users/me/Vault')
    expect(canonicalVaultRoot('/Users/me/Other/../Vault')).toBe('/Users/me/Vault')
    expect(canonicalVaultRoot('/')).toBe('/')
  })

  it('normalizes Windows separators and drive-letter case', () => {
    expect(canonicalVaultRoot('c:\\Vaults\\Work\\', 'win32')).toBe('C:/Vaults/Work')
    expect(canonicalVaultRoot('C:/Vaults/Work', 'win32')).toBe('C:/Vaults/Work')
    expect(sameVaultRoot('c:\\Vaults\\Work', 'C:/Vaults/Work/', 'win32')).toBe(true)
  })

  it('keeps case on POSIX (case-sensitive volumes exist)', () => {
    expect(sameVaultRoot('/Vaults/Work', '/vaults/work')).toBe(false)
  })
})

describe('routeVaultEvent', () => {
  const primary = { vaultId: 'vault_a', path: '/vaults/A' }
  const secondary = { vaultId: 'vault_b', path: '/vaults/B' }

  it('routes a vault-id tagged event to the vault with that id, whatever its root spelling', () => {
    expect(routeVaultEvent({ vaultId: 'vault_b', root: '/vaults/B/' }, [primary, secondary])).toBe('vault_b')
    expect(routeVaultEvent({ vaultId: 'vault_b' }, [primary, secondary])).toBe('vault_b')
  })

  it('prefers the vault matching both id and root when a copied vault shares an id', () => {
    const copy = { vaultId: 'vault_b', path: '/vaults/B copy' }
    expect(routeVaultEvent({ vaultId: 'vault_b', root: '/vaults/B copy' }, [primary, secondary, copy])).toBe('vault_b')
    expect(routeVaultEvent({ vaultId: 'vault_b', root: '/vaults/B copy' }, [primary, copy, secondary])).toBe('vault_b')
    expect(vaultEventTargetsVault({ vaultId: 'vault_b', root: '/vaults/B copy' }, copy, [secondary, copy])).toBe(true)
    expect(vaultEventTargetsVault({ vaultId: 'vault_b', root: '/vaults/B copy' }, secondary, [secondary, copy])).toBe(false)
  })

  it('falls back to the canonical root while the id is not known yet (pre-stamp fallback ids)', () => {
    expect(routeVaultEvent({ vaultId: 'vault_stamped', root: '/vaults/B//' }, [primary, { vaultId: 'vault_fallback', path: '/vaults/B' }])).toBe('vault_fallback')
    expect(routeVaultEvent({ root: '/vaults/A/' }, [primary, secondary])).toBe('vault_a')
  })

  it('drops events for vaults that are not mounted', () => {
    expect(routeVaultEvent({ vaultId: 'vault_z', root: '/vaults/Z' }, [primary, secondary])).toBeNull()
    expect(routeVaultEvent({ root: '/vaults/Z' }, [primary])).toBeNull()
  })

  it('routes untagged events (single-vault native bridges) to the primary vault only', () => {
    expect(routeVaultEvent({}, [primary, secondary])).toBe('vault_a')
    expect(vaultEventTargetsVault({}, secondary, [primary, secondary])).toBe(false)
    expect(vaultEventTargetsVault({}, primary, [primary, secondary])).toBe(true)
  })
})
