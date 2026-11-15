// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { syncEventTargetsVault } from './syncEventVaultFilter'

describe('syncEventTargetsVault', () => {
  it('accepts events tagged with this vault root (trailing separators ignored)', () => {
    expect(syncEventTargetsVault({ repoPath: '/vaults/A/' }, { vaultPath: '/vaults/A' })).toBe(true)
  })

  it('rejects events tagged with another vault root or vault id', () => {
    expect(syncEventTargetsVault({ repoPath: '/vaults/A' }, { vaultPath: '/vaults/B' })).toBe(false)
    expect(syncEventTargetsVault({ vaultId: 'vault_a' }, { vaultPath: '/vaults/B', vaultId: 'vault_b' })).toBe(false)
  })

  it('accepts untagged events (single-vault mobile bridge, older helpers)', () => {
    expect(syncEventTargetsVault({}, { vaultPath: '/vaults/B', vaultId: 'vault_b' })).toBe(true)
  })

  it('iOS windows: every bridge gets every event, and each window keeps only its own vaults', () => {
    // The process's LAN runtime broadcasts to every window's bridge. Primary-vault events are
    // untagged (every window's primary is the one process primary); a mounted vault's are tagged.
    const primary = { vaultId: 'vault_main', path: '/app/Documents/vault' }
    const mountedB = { vaultId: 'vault_b', path: '/app/Mounted/b' }
    const windowWithB = [primary, mountedB]
    const windowWithoutB = [primary]
    const untagged = {}
    const taggedB = { repoPath: '/app/Mounted/b', vaultId: 'vault_b' }
    expect(syncEventTargetsVault(untagged, { vaultPath: primary.path, vaultId: primary.vaultId }, windowWithB)).toBe(true)
    expect(syncEventTargetsVault(untagged, { vaultPath: primary.path, vaultId: primary.vaultId }, windowWithoutB)).toBe(true)
    expect(syncEventTargetsVault(untagged, { vaultPath: mountedB.path, vaultId: mountedB.vaultId }, windowWithB)).toBe(false)
    expect(syncEventTargetsVault(taggedB, { vaultPath: mountedB.path, vaultId: mountedB.vaultId }, windowWithB)).toBe(true)
    // A window that never mounted B must not reindex B's paths into its primary.
    expect(syncEventTargetsVault(taggedB, { vaultPath: primary.path, vaultId: primary.vaultId }, windowWithoutB)).toBe(false)
    expect(syncEventTargetsVault(taggedB, { vaultPath: primary.path, vaultId: primary.vaultId }, windowWithB)).toBe(false)
  })
})
