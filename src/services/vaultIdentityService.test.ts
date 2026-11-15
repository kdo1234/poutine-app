import { afterEach, describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import type { AppSettingsEntriesChange } from '../platform/appSettingsChange'
import {
  currentUserFromAppSettings,
  currentUserByVaultKey,
  ensureVaultIdentity,
  loadEffectiveVaultSettings,
  saveCurrentUserForVault,
} from './vaultIdentityService'
import { vaultIdForPath, vaultNameFromPath } from '../domain/vaultPathIdentity'
import { carryAdoptedVaultSettings } from '../domain/vaultIdAdoption'
import { parseVaultSettings, serializeVaultSettings, vaultSettingsKeyFor } from './vaultSettings'

type PoutineWindow = {
  readFile?: (path: string) => Promise<string>
  writeFile?: (path: string, content: string) => Promise<unknown>
  deleteFile?: (path: string) => Promise<{ ok: true }>
  deleteRemoteSyncToken?: (vaultKey: string) => Promise<{ ok: true }>
  readAppSettings?: () => Promise<Record<string, unknown>>
  writeAppSettings?: (patch: Record<string, unknown>) => Promise<{ ok: true }>
  writeAppSettingsEntries?: (key: string, change: AppSettingsEntriesChange) => Promise<{ ok: true }>
}

function installPoutine(api: PoutineWindow) {
  Object.defineProperty(window, 'poutine', { configurable: true, value: api })
}

/** In-memory vault settings file + app settings store for the full stamp/migrate cycle. */
function fakeVaultEnvironment(initialYaml: string | null, initialAppSettings: Record<string, unknown> = {}) {
  const state = { yaml: initialYaml, appSettings: { ...initialAppSettings }, files: {} as Record<string, string>, deletedTokens: [] as string[] }
  installPoutine({
    readFile: async (path) => {
      const file = state.files[path]
      if (file !== undefined) return file
      if (state.yaml === null || !path.endsWith('settings/settings.yaml')) throw new Error('not found')
      return state.yaml
    },
    writeFile: async (_path, content) => {
      state.yaml = content
      return { ok: true }
    },
    deleteFile: async (path) => {
      Reflect.deleteProperty(state.files, path)
      return { ok: true }
    },
    readAppSettings: async () => state.appSettings,
    deleteRemoteSyncToken: async (key) => { state.deletedTokens.push(key); return { ok: true } },
    ...inMemoryAppSettingsWriters(() => state.appSettings, (next) => { state.appSettings = next }),
  })
  return state
}

describe('vault identity service', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  // Two devices paired: joining restamps this vault's settings.yaml with the peer's vaultId
  // (VaultIdentity.stamp), and the device-local settings kept under the old id were lost. The
  // folder then moves before the next open (an iOS app update moves the data container; a desktop
  // vault folder is moved or renamed), so nothing that follows the folder can find them again.
  it('keeps the current user and sync status of a vault that adopted a peer id and then moved, and drops the remote sync its relay would refuse', async () => {
    const before = '/containers/OLD/PoutineVault'
    const after = '/containers/NEW/PoutineVault'
    const status = { state: 'synced', at: '2026-11-01T00:00:00.000Z' }
    const remote = { enabled: true, url: 'https://relay.example/v' }
    const state = fakeVaultEnvironment(serializeVaultSettings({ ...parseVaultSettings(''), vaultId: 'vault_mine', createdAt: '2026-09-01T00:00:00.000Z', name: 'Home' }), {
      syncStatusByVault: { vault_mine: status, vault_other: { state: 'idle' } },
      remoteSyncByVault: { vault_mine: remote },
    })
    expect((await ensureVaultIdentity(before)).currentUserId).toBe('')
    await saveCurrentUserForVault('vault_mine', 'person_kim')

    state.yaml = serializeVaultSettings({ ...parseVaultSettings(state.yaml ?? ''), vaultId: 'vault_peer' })
    // What both app-settings owners run on the joined event (Electron main, the iOS platform API).
    await carryAdoptedVaultSettings(
      { kind: 'vault_join', errorCode: 'joined', vaultIdAdoption: { previousVaultId: 'vault_mine', vaultId: 'vault_peer' } },
      async (patchFor) => { state.appSettings = { ...state.appSettings, ...patchFor(state.appSettings) } },
    )

    expect((await ensureVaultIdentity(after)).currentUserId).toBe('person_kim')
    expect((await loadEffectiveVaultSettings(after)).currentUserId).toBe('person_kim')
    expect(state.appSettings[currentUserByVaultKey]).toEqual({ vault_peer: 'person_kim' })
    expect(state.appSettings.syncStatusByVault).toEqual({ vault_peer: status, vault_other: { state: 'idle' } })
    // The relay's main holds the vault under vault_mine and refuses vault_peer (RemoteGitRelayError.wrongVault).
    expect(state.appSettings.remoteSyncByVault).toEqual({})
  })

  // The live event never ran (the iOS app killed mid-sync, Electron main gone between the stamp
  // and the event): the record native wrote before the stamp carries it at the next open.
  it('carries an adoption whose live event never ran at the next open from a moved folder, then removes the record', async () => {
    const after = '/containers/NEW/PoutineVault'
    const record = `${after}/.poutine/sync/vault-id-adoptions.json`
    const state = fakeVaultEnvironment(serializeVaultSettings({ ...parseVaultSettings(''), vaultId: 'vault_peer', createdAt: '2026-09-01T00:00:00.000Z', name: 'Home' }), {
      [currentUserByVaultKey]: { vault_mine: 'person_kim' },
      syncStatusByVault: { vault_mine: { state: 'synced' } },
    })
    state.files[record] = JSON.stringify({ adoptions: [{ previousVaultId: 'vault_mine', vaultId: 'vault_peer' }] })

    expect((await ensureVaultIdentity(after)).currentUserId).toBe('person_kim')
    expect(state.appSettings[currentUserByVaultKey]).toEqual({ vault_peer: 'person_kim' })
    expect(state.appSettings.syncStatusByVault).toEqual({ vault_peer: { state: 'synced' } })
    expect(Object.keys(state.files)).toEqual([])
    expect(state.deletedTokens).toEqual(['vault_mine'])
  })

  it('removes a record whose stamp never happened without carrying anything', async () => {
    const root = '/vaults/home'
    const state = fakeVaultEnvironment(serializeVaultSettings({ ...parseVaultSettings(''), vaultId: 'vault_mine', createdAt: '2026-09-01T00:00:00.000Z', name: 'Home' }), {
      [currentUserByVaultKey]: { vault_mine: 'person_kim' },
    })
    state.files[`${root}/.poutine/sync/vault-id-adoptions.json`] = JSON.stringify({ adoptions: [{ previousVaultId: 'vault_mine', vaultId: 'vault_peer' }] })

    expect((await ensureVaultIdentity(root)).currentUserId).toBe('person_kim')
    expect(state.appSettings[currentUserByVaultKey]).toEqual({ vault_mine: 'person_kim' })
    expect(Object.keys(state.files)).toEqual([])
  })

  it('derives stable path fallback ids and names', () => {
    expect(vaultIdForPath('/vaults/Alpha')).toBe(vaultIdForPath('/vaults/Alpha'))
    expect(vaultIdForPath('/vaults/Alpha')).not.toBe(vaultIdForPath('/vaults/Beta'))
    expect(vaultIdForPath('/vaults/Alpha')).toMatch(/^vault_/)
    expect(vaultNameFromPath('/vaults/Alpha/')).toBe('Alpha')
    expect(vaultSettingsKeyFor({ vaultId: 'vault_stamped' }, '/vaults/Alpha')).toBe('vault_stamped')
    expect(vaultSettingsKeyFor({}, '/vaults/Alpha')).toBe(vaultIdForPath('/vaults/Alpha'))
  })

  it('stamps identity into an unstamped vault and keeps it stable afterwards', async () => {
    const env = fakeVaultEnvironment(serializeVaultSettings({ systemPrompt: 'hi', currentUserId: '' }))

    const first = await ensureVaultIdentity('/vaults/Alpha')
    expect(first.vaultId).toMatch(/^vault_[a-z0-9]{12}$/)
    expect(first.createdAt).toBeTruthy()
    expect(first.name).toBe('Alpha')
    const onDisk = parseVaultSettings(env.yaml ?? '')
    expect(onDisk.vaultId).toBe(first.vaultId)

    const second = await ensureVaultIdentity('/vaults/Alpha')
    expect(second.vaultId).toBe(first.vaultId)
    expect(second.createdAt).toBe(first.createdAt)
  })

  it('stamps an unstamped vault once when two opens race (single-flight per root)', async () => {
    const env = fakeVaultEnvironment(serializeVaultSettings({ systemPrompt: 'hi', currentUserId: '' }))
    const writes: string[] = []
    const baseWrite = window.poutine?.writeFile
    installPoutine({
      readFile: async () => env.yaml ?? '',
      // A slow settings write widens the race window between openVaultPath's
      // stamp and the boot effect's stamp for the same root.
      writeFile: async (path, content) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        writes.push(content)
        return baseWrite?.(path, content)
      },
      readAppSettings: async () => env.appSettings,
      ...inMemoryAppSettingsWriters(() => env.appSettings, (next) => { env.appSettings = next }),
    })

    const [first, second] = await Promise.all([ensureVaultIdentity('/vaults/Alpha'), ensureVaultIdentity('/vaults/Alpha')])

    expect(first.vaultId).toBeTruthy()
    expect(second.vaultId).toBe(first.vaultId)
    expect(writes).toHaveLength(1)
    expect(parseVaultSettings(env.yaml ?? '').vaultId).toBe(first.vaultId)
    // Once settled, a later call re-reads disk instead of reusing a stale promise.
    expect((await ensureVaultIdentity('/vaults/Alpha')).vaultId).toBe(first.vaultId)
  })

  it('never reads or moves a currentUserId key in settings.yaml: the current user is device-local only', async () => {
    const env = fakeVaultEnvironment('format: poutine.settings.v1\nsystemPrompt: hi\ncurrentUserId: person_alex\n')

    const settings = await ensureVaultIdentity('/vaults/Alpha')
    expect(settings.vaultId).toMatch(/^vault_/)
    expect(settings.currentUserId).toBe('')
    expect(env.appSettings[currentUserByVaultKey]).toBeUndefined()
    // The stamp keeps the key as one it does not know (STORE-4), and never reads it.
    expect(env.yaml).toContain('currentUserId: person_alex')
    expect(parseVaultSettings(env.yaml ?? '').currentUserId).toBe('')
  })

  it('uses the device-local user of a stamped vault', async () => {
    const env = fakeVaultEnvironment(
      serializeVaultSettings({ systemPrompt: '', currentUserId: '', vaultId: 'vault_fixed0000000', createdAt: '2026-01-01T00:00:00.000Z', name: 'Alpha' }),
      { [currentUserByVaultKey]: { vault_fixed0000000: 'person_local' } },
    )

    const settings = await ensureVaultIdentity('/vaults/Alpha')
    expect(settings.currentUserId).toBe('person_local')
    const map = env.appSettings[currentUserByVaultKey] as Record<string, string>
    expect(map.vault_fixed0000000).toBe('person_local')
  })

  it('opens unstamped (path-fallback identity) when the vault is read-only', async () => {
    const appSettings: Record<string, unknown> = {}
    installPoutine({
      readFile: async () => serializeVaultSettings({ systemPrompt: 'hi', currentUserId: '' }),
      writeFile: async () => {
        throw new Error('read-only')
      },
      readAppSettings: async () => appSettings,
      ...inMemoryAppSettingsWriters(() => appSettings, (next) => Object.assign(appSettings, next)),
    })

    const settings = await ensureVaultIdentity('/vaults/Alpha')
    // An unpersisted stamp must not become the session identity — a random id
    // per boot would re-key the registry on every launch.
    expect(settings.vaultId).toBeUndefined()
    expect(settings.systemPrompt).toBe('hi')
  })

  it('never stamps or saves over a settings.yaml it cannot read (READ-2)', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    installPoutine({
      readFile: async () => { throw new Error('EACCES: permission denied') },
      writeFile,
      readAppSettings: async () => ({}),
      writeAppSettings: async () => ({ ok: true }),
    })

    await expect(ensureVaultIdentity('/vaults/Alpha')).rejects.toThrow(/could not be read/)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('loadEffectiveVaultSettings overlays the device-local current user without writing', async () => {
    const writeAppSettings = vi.fn(async () => ({ ok: true as const }))
    installPoutine({
      readFile: async () => serializeVaultSettings({ systemPrompt: 'hi', currentUserId: '', vaultId: 'vault_fixed0000000' }),
      readAppSettings: async () => ({ [currentUserByVaultKey]: { vault_fixed0000000: 'person_local' } }),
      writeAppSettings,
    })

    const settings = await loadEffectiveVaultSettings('/vaults/Alpha')
    expect(settings.currentUserId).toBe('person_local')
    expect(writeAppSettings).not.toHaveBeenCalled()
  })

  it('saveCurrentUserForVault patches only the vault key it targets', async () => {
    const env = fakeVaultEnvironment(null, { [currentUserByVaultKey]: { vault_other: 'person_b' } })

    await saveCurrentUserForVault('vault_fixed0000000', 'person_a')
    expect(env.appSettings[currentUserByVaultKey]).toEqual({ vault_other: 'person_b', vault_fixed0000000: 'person_a' })

    await saveCurrentUserForVault('vault_fixed0000000', '')
    expect(env.appSettings[currentUserByVaultKey]).toEqual({ vault_other: 'person_b' })
  })
})

describe('currentUserFromAppSettings', () => {
  it('reads the device-local user by vaultId, or by the path key while unstamped', () => {
    const appSettings = {
      currentUserByVault: { vault_stamped: 'person_a', vault_old: 'person_b', [vaultIdForPath('/v/unstamped')]: 'person_c' },
    }
    expect(currentUserFromAppSettings(appSettings, { vaultId: 'vault_stamped' }, '/v/a')).toBe('person_a')
    expect(currentUserFromAppSettings(appSettings, {}, '/v/unstamped')).toBe('person_c')
    expect(currentUserFromAppSettings(appSettings, { vaultId: 'vault_new' }, '/v/moved')).toBe('')
    expect(currentUserFromAppSettings(null, { vaultId: 'vault_stamped' }, '/v/a')).toBe('')
  })
})
