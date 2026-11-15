import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import contract from '../shared/contracts/vault-identity/parser-cases.json' with { type: 'json' }
import { useTempDirs } from '../src/test/tempDirs'
import { vaultIdFromSettingsYaml } from '../src/services/vaultSettings'
import { vaultIdsOfRoots, grantedVaultRootForMount, knownVaultRefusalMessage, knownVaultRootForMount, readVaultSettingsYamlSync, vaultIdNamesRoot, vaultRecordsToRegister, vaultRootNamedBy } from './knownVaultTrust'
import { poutineElectronLogger } from './logger'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })
const loggedEvents = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => call[0])

const settings = {
  vaults: {
    vault_alpha: { id: 'vault_alpha', name: 'Alpha', path: '/vaults/Alpha' },
    vault_beta: { id: 'vault_beta', name: 'Beta', path: '/vaults/Beta' },
  },
}

function reader(files: Record<string, string>) {
  return (root: string) => files[root]
}

describe('knownVaultRootForMount (M2)', () => {
  it('trusts a registered vault whose folder carries the registered durable id', () => {
    expect(knownVaultRootForMount(settings, '/vaults/Alpha/', reader({ '/vaults/Alpha': 'format: poutine.settings.v1\nvaultId: vault_alpha\n' })))
      .toEqual({ ok: true, root: '/vaults/Alpha', vaultId: 'vault_alpha' })
  })

  it('refuses a folder that is not in the vault registry', () => {
    const refused = knownVaultRootForMount(settings, '/Users/me/.ssh', reader({ '/Users/me/.ssh': 'format: poutine.settings.v1\nvaultId: vault_alpha\n' }))
    expect(refused).toEqual({ ok: false, reason: 'unknown-vault' })
    if (!refused.ok) expect(knownVaultRefusalMessage(refused)).toBe('This folder is not a known vault. Choose it with “Mount another vault…”.')
  })

  it('refuses a registered path whose folder carries another (or no) vault id', () => {
    expect(knownVaultRootForMount(settings, '/vaults/Beta', reader({ '/vaults/Beta': 'format: poutine.settings.v1\nvaultId: vault_other\n' })).ok).toBe(false)
    expect(knownVaultRootForMount(settings, '/vaults/Beta', reader({})).ok).toBe(false)
  })

  it('trusts a registered vault whose settings file has CRLF line endings', () => {
    expect(knownVaultRootForMount(settings, '/vaults/Alpha', reader({ '/vaults/Alpha': 'format: poutine.settings.v1\r\nvaultId: vault_alpha\r\n' })).ok).toBe(true)
  })
})

// TS half of shared/contracts/vault-identity/parser-cases.json; Swift VaultIdentity.parseVaultId
// reads the same cases (VaultIdentityContractTests.swift), so main and the sync layer agree on
// which folder is which vault.
describe('settings.yaml vaultId contract (shared/contracts/vault-identity, N12)', () => {
  it.each(contract.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    expect(vaultIdFromSettingsYaml(entry.yaml) ?? null).toBe(entry.vaultId)
  })
})

describe('vaultRecordsToRegister (M2, SEC-1)', () => {
  const trusted = new Set(['/vaults/Work', '/vaults/Home'])
  const deps = {
    trustedRoot: async (path: string) => (trusted.has(path.replace(/\/+$/u, '')) ? path.replace(/\/+$/u, '') : null),
    readSettingsYaml: reader({ '/vaults/Work': 'format: poutine.settings.v1\nvaultId: vault_work\n', '/vaults/Home': 'name: Home\n', '/Users/me/rogue': 'format: poutine.settings.v1\nvaultId: vault_rogue\n' }),
  }

  it('registers a chooser-mounted vault: a trusted root that carries the record id', async () => {
    await expect(vaultRecordsToRegister({ vault_work: { id: 'vault_work', name: 'Work', path: '/vaults/Work/' } }, deps))
      .resolves.toEqual({ vault_work: { id: 'vault_work', name: 'Work', path: '/vaults/Work' } })
  })

  it('drops a record whose folder is not trusted, carries another id or no id at all', async () => {
    await expect(vaultRecordsToRegister({
      vault_evil: { id: 'vault_evil', name: 'Evil', path: '/Users/me/secrets' },
      // A folder the renderer stamped itself is still no root main granted.
      vault_rogue: { id: 'vault_rogue', name: 'Rogue', path: '/Users/me/rogue' },
      vault_forged: { id: 'vault_forged', name: 'Forged', path: '/vaults/Work' },
      vault_home: { id: 'vault_home', name: 'Home', path: '/vaults/Home' },
    }, deps)).resolves.toEqual({})
  })
})

describe('vaultIdNamesRoot (SEC-1)', () => {
  const deps = {
    stampedId: async (root: string) => ({ '/vaults/Work': 'vault_work' } as Record<string, string>)[root],
    pathId: (root: string) => `vault_path_${root.split('/').pop()}`,
    registry: { vault_alias: { id: 'vault_alias', name: 'Work', path: '/vaults/Work/' } },
  }

  it('accepts the stamped, path-derived or registered id of a folder the window opened, nothing else', async () => {
    await expect(vaultIdNamesRoot('vault_work', ['/vaults/Work'], deps)).resolves.toBe(true)
    await expect(vaultIdNamesRoot('vault_path_Home', ['/vaults/Home'], deps)).resolves.toBe(true)
    await expect(vaultIdNamesRoot('vault_alias', ['/vaults/Work'], deps)).resolves.toBe(true)
    await expect(vaultIdNamesRoot('vault_work', ['/vaults/Home'], deps)).resolves.toBe(false)
    await expect(vaultIdNamesRoot('vault_alias', [], deps)).resolves.toBe(false)
    await expect(vaultIdNamesRoot('', ['/vaults/Work'], deps)).resolves.toBe(false)
  })

  it('lists every id that names the opened folders, as vaultRootNamedBy accepts them', async () => {
    const ids = await vaultIdsOfRoots(['/vaults/Work'], deps)
    expect([...ids].sort()).toEqual(['vault_alias', 'vault_path_Work', 'vault_work'])
    for (const id of ['vault_work', 'vault_alias', 'vault_path_Work']) expect(ids.has(id), id).toBe(await vaultIdNamesRoot(id, ['/vaults/Work'], deps))
    expect(ids.has('vault_path_Home')).toBe(false)
  })

  it('names the folder the id belongs to, so its registry record is the folder the window opened', async () => {
    await expect(vaultRootNamedBy('vault_work', ['/vaults/Home', '/vaults/Work'], deps)).resolves.toBe('/vaults/Work')
    await expect(vaultRootNamedBy('vault_path_Home', ['/vaults/Home', '/vaults/Work'], deps)).resolves.toBe('/vaults/Home')
    await expect(vaultRootNamedBy('vault_work', ['/vaults/Home'], deps)).resolves.toBeUndefined()
  })
})

describe('grantedVaultRootForMount (M2)', () => {
  const read = reader({ '/vaults/Work': 'format: poutine.settings.v1\nvaultId: vault_work\n', '/vaults/Plain': 'name: Plain\n', '/Users/me/rogue': 'format: poutine.settings.v1\nvaultId: vault_rogue\n' })
  const trusted = (root: string) => root === '/vaults/Work' || root === '/vaults/Plain'

  it('mounts a folder main granted by its stamped id, before any registry record', () => {
    expect(grantedVaultRootForMount('/vaults/Work/', trusted, read)).toEqual({ ok: true, root: '/vaults/Work', vaultId: 'vault_work' })
  })

  it('leaves an untrusted folder, or one without an id, to the registry check', () => {
    expect(grantedVaultRootForMount('/Users/me/rogue', trusted, read)).toBeNull()
    expect(grantedVaultRootForMount('/vaults/Plain', trusted, read)).toBeNull()
    expect(grantedVaultRootForMount('', trusted, read)).toBeNull()
  })
})

describe('vault settings read', () => {
  it('logs an unreadable settings.yaml and still answers undefined; a missing file does not log', () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      expect(readVaultSettingsYamlSync(temp.make('poutine-settings-missing-'))).toBeUndefined()
      expect(loggedEvents(logged)).not.toContain('vault.settings_yaml_unreadable')
      const root = temp.make('poutine-settings-dir-')
      mkdirSync(join(root, 'settings', 'settings.yaml'), { recursive: true })
      expect(readVaultSettingsYamlSync(root)).toBeUndefined()
      expect(loggedEvents(logged)).toContain('vault.settings_yaml_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
