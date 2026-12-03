import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { parseRuntimeProfile, runtimeProfilePaths, settingsWithStartupVault } from './runtimeProfile'

describe('runtime profile', () => {
  it('uses the real profile when no override is given', () => {
    const profile = parseRuntimeProfile({}, ['electron', '.'], false)
    expect(profile).toEqual({ profileDir: null, vaultPath: null })
    expect(runtimeProfilePaths(profile, '/Users/me/Library/Application Support')).toEqual({
      userData: join('/Users/me/Library/Application Support', 'Poutine'),
      documents: null,
      logs: null,
      isTemporary: false,
    })
  })

  it('reads POUTINE_PROFILE_DIR and POUTINE_VAULT from the environment', () => {
    const profile = parseRuntimeProfile({ POUTINE_PROFILE_DIR: '/tmp/p0-profile', POUTINE_VAULT: '/tmp/p0-vault' }, ['electron', '.'], false)
    expect(profile).toEqual({ profileDir: resolve('/tmp/p0-profile'), vaultPath: resolve('/tmp/p0-vault') })
  })

  it('reads --profile and --vault flags in both spellings', () => {
    expect(parseRuntimeProfile({}, ['electron', '.', '--profile', '/tmp/a', '--vault=/tmp/b'], false)).toEqual({
      profileDir: resolve('/tmp/a'),
      vaultPath: resolve('/tmp/b'),
    })
  })

  it('never points a temporary profile at the real Poutine userData folder', () => {
    const paths = runtimeProfilePaths({ profileDir: '/tmp/p0-profile', vaultPath: null }, '/Users/me/Library/Application Support')
    expect(paths).toEqual({
      userData: join('/tmp/p0-profile', 'userData'),
      documents: join('/tmp/p0-profile', 'Documents'),
      logs: join('/tmp/p0-profile', 'logs'),
      isTemporary: true,
    })
    expect(paths.userData.startsWith('/Users/me/Library')).toBe(false)
  })

  it('registers the startup vault and makes it the active vault', () => {
    const next = settingsWithStartupVault({ theme: 'system' }, '/tmp/p0-vault', '2026-09-25T00:00:00.000Z')
    const vaults = next.vaults as Record<string, { path: string }>
    const activeId = next.lastActiveVaultId as string
    expect(activeId).toBeTruthy()
    expect(vaults[activeId]?.path).toBe(resolve('/tmp/p0-vault'))
    expect(next.theme).toBe('system')
  })

  it('keeps previously registered vaults when adding the startup vault', () => {
    const first = settingsWithStartupVault({}, '/tmp/vault-a', '2026-09-25T00:00:00.000Z')
    const second = settingsWithStartupVault(first, '/tmp/vault-b', '2026-09-25T00:00:01.000Z')
    const paths = Object.values(second.vaults as Record<string, { path: string }>).map((vault) => vault.path).sort()
    expect(paths).toEqual([resolve('/tmp/vault-a'), resolve('/tmp/vault-b')].sort())
    expect((second.vaults as Record<string, { path: string }>)[second.lastActiveVaultId as string]?.path).toBe(resolve('/tmp/vault-b'))
  })

  it('reuses the durable vault id already registered for the same path on relaunch', () => {
    const settings = {
      vaults: {
        vault_pathid: { id: 'vault_pathid', name: 'TempVault', path: '/tmp/p0-vault' },
        vault_durable: { id: 'vault_durable', name: 'TempVault', path: '/tmp/p0-vault' },
      },
      lastActiveVaultId: 'vault_durable',
    }
    const next = settingsWithStartupVault(settings, '/tmp/p0-vault', '2026-09-25T00:00:02.000Z')
    expect(next.lastActiveVaultId).toBe('vault_durable')
    expect(Object.keys(next.vaults as Record<string, unknown>).sort()).toEqual(['vault_durable', 'vault_pathid'])
  })
})
