import { afterEach, describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import { initPlatformApi, platformCapability } from '../platform/platformApi'
import {
  clearRemoteSyncConfig,
  hasRemoteSyncToken,
  loadRemoteSyncConfig,
  chatDeleteConfirmation,
  objectDeleteConfirmation,
  remoteSyncAvailable,
  remoteSyncByVaultKey,
  remoteSyncDeleteNotice,
  remoteSyncOn,
  saveRemoteSyncConfig,
  setRemoteSyncToken,
} from './remoteSyncConfig'

function installPlatform(settings: Record<string, unknown>, secrets: Map<string, string>, files: Record<string, string> = {}) {
  initPlatformApi({
    readAppSettings: vi.fn(async () => settings),
    readFile: vi.fn(async (path: string) => {
      if (path in files) return files[path]
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    }),
    ...inMemoryAppSettingsWriters(() => settings, (next) => Object.assign(settings, next)),
    // Purpose-scoped secret IPC: status/save/delete only, no read-back.
    remoteSyncTokenStatus: vi.fn(async (vaultKey: string) => ({ saved: secrets.has(`remoteSyncToken_${vaultKey}`) })),
    setRemoteSyncToken: vi.fn(async (vaultKey: string, token: string) => {
      secrets.set(`remoteSyncToken_${vaultKey}`, token)
      return { ok: true as const }
    }),
    deleteRemoteSyncToken: vi.fn(async (vaultKey: string) => {
      secrets.delete(`remoteSyncToken_${vaultKey}`)
      return { ok: true as const }
    }),
    lanSyncCommand: vi.fn(async () => ({ ok: true as const })),
  } as never)
}

describe('remoteSyncConfig service', () => {
  afterEach(() => {
    initPlatformApi(null as never)
  })

  it('stores per-vault remote config in app settings and tokens in secure storage', async () => {
    const settings: Record<string, unknown> = {}
    const secrets = new Map<string, string>()
    installPlatform(settings, secrets)

    expect(remoteSyncAvailable()).toBe(true)
    expect(await loadRemoteSyncConfig('vault_a')).toBeNull()
    expect(await remoteSyncOn('vault_a')).toBe(false)

    await saveRemoteSyncConfig('vault_a', { remoteUrl: ' https://github.com/k/vault.git ', username: ' k ' })
    expect(await loadRemoteSyncConfig('vault_a')).toEqual({ remoteUrl: 'https://github.com/k/vault.git', username: 'k' })
    expect(await remoteSyncOn('vault_a')).toBe(true)
    // PV6: while Remote Sync is on, a delete says the remote keeps the history; other vaults don't.
    expect((await objectDeleteConfirmation('note "Plans"', 'vault_a')).message).toBe(`You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine. ${remoteSyncDeleteNotice}`)
    expect((await objectDeleteConfirmation('note "Plans"', 'vault_c')).message).toBe('You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.')
    // Config is keyed per vault — a second vault is independent.
    await saveRemoteSyncConfig('vault_b', { remoteUrl: '/Users/example/relay.git' })
    expect(await loadRemoteSyncConfig('vault_b')).toEqual({ remoteUrl: '/Users/example/relay.git' })
    expect(Object.keys((settings[remoteSyncByVaultKey] ?? {}) as Record<string, unknown>).sort()).toEqual(['vault_a', 'vault_b'])

    // The token NEVER lands in app settings — secure storage only, per vault.
    await setRemoteSyncToken('vault_a', ' ghp_secret ', ' https://github.com/k/vault ')
    expect(secrets.get('remoteSyncToken_vault_a')).toBe('ghp_secret')
    // Main binds the token to the remote it was saved for.
    expect(platformCapability('secureKeyStorage')?.setRemoteSyncToken).toHaveBeenCalledWith('vault_a', 'ghp_secret', 'https://github.com/k/vault')
    expect(await hasRemoteSyncToken('vault_a')).toBe(true)
    expect(await hasRemoteSyncToken('vault_b')).toBe(false)
    expect(JSON.stringify(settings)).not.toContain('ghp_secret')

    // Disconnect clears both the config entry and the token.
    await clearRemoteSyncConfig('vault_a')
    expect(await loadRemoteSyncConfig('vault_a')).toBeNull()
    expect(await remoteSyncOn('vault_a')).toBe(false)
    expect(await hasRemoteSyncToken('vault_a')).toBe(false)
    expect(await loadRemoteSyncConfig('vault_b')).toEqual({ remoteUrl: '/Users/example/relay.git' })
  })

  // PV6: a saved chat lives in the vault, so its delete confirm (not undoable) carries the
  // Remote Sync history notice while Remote Sync is on for that chat's vault, keyed by the vault's stamped id.
  it.each([
    ['/vaults/synced', `This cannot be undone. ${remoteSyncDeleteNotice}`],
    ['/vaults/local', 'This cannot be undone.'],
    ['/vaults/unstamped', 'This cannot be undone.'],
  ])('chat delete confirm for %s', async (vaultPath, message) => {
    const settings: Record<string, unknown> = {}
    installPlatform(settings, new Map(), {
      '/vaults/synced/settings/settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_synced01\n',
      '/vaults/local/settings/settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_local01\n',
    })
    await saveRemoteSyncConfig('vault_synced01', { remoteUrl: 'https://gitlab.example.invalid/team/vault.git' })
    expect(await chatDeleteConfirmation('chat', vaultPath)).toEqual({ title: 'Delete chat', message, confirmTitle: 'Delete', cancelTitle: 'Cancel' })
  })

  it('rejects empty tokens and ignores malformed settings entries', async () => {
    const settings: Record<string, unknown> = { [remoteSyncByVaultKey]: { bad: 42, worse: { remoteUrl: '' } } }
    const secrets = new Map<string, string>()
    installPlatform(settings, secrets)

    await expect(setRemoteSyncToken('vault_a', '   ')).rejects.toThrow('Token is empty.')
    expect(await loadRemoteSyncConfig('bad')).toBeNull()
    expect(await loadRemoteSyncConfig('worse')).toBeNull()
  })
})
