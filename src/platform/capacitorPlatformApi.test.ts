import { afterEach, describe, expect, it, vi } from 'vitest'
import { contentRevision } from '../domain/contentRevision'
import { normalizeAppSettingsWithVaultIdentity, savedGroupsFromTabLayout, tabLayoutFromSavedGroups } from './vaultIdentity'
import type { ResetViewStateRequest } from './windowSessionTypes'
import { vaultIdForPath } from '../domain/vaultPathIdentity'
import { vaultSettingsFormat } from '../services/vaultSettingsRead'
import { mobileAppSettingsForVaultPath, mobileAppSettingsPath, mobileSettingsForVaultPath } from './capacitorPlatformApi'

const sceneWindowId = 'ios_scene_primary'

describe('shared app settings path', () => {
  it('the shared app settings path is the one Swift is generated with', () => {
    expect(mobileAppSettingsPath).toBe('settings/app-settings.json')
  })
})

describe('mobile app settings', () => {
  it('returns enough vault identity for the phone menu to show the local vault', () => {
    const settings = mobileAppSettingsForVaultPath('/app/sandbox/Sources/PoutineVault', sceneWindowId)
    const normalized = normalizeAppSettingsWithVaultIdentity(settings, { windowId: sceneWindowId })

    expect(normalized.lastActiveVaultId).toBe(settings.vaultId)
    expect(normalized.vaults[String(settings.vaultId)]).toMatchObject({
      name: 'PoutineVault',
      path: '/app/sandbox/Sources/PoutineVault',
    })
    expect(normalized.windows[sceneWindowId]).toMatchObject({
      id: sceneWindowId,
      vaultId: settings.vaultId,
    })
  })

  it('derives the same path-based vault id as the desktop vault identity (byte-identical)', () => {
    const settings = mobileAppSettingsForVaultPath(' /vaults/Alpha ', sceneWindowId)
    expect(settings.vaultId).toBe('vault_nvnbbc')
    expect(settings.vaultId).toBe(vaultIdForPath('/vaults/Alpha'))
    expect(settings.vaultRecord).toEqual({ id: 'vault_nvnbbc', name: 'Alpha', path: '/vaults/Alpha' })
  })

  it('rebases stale simulator vault identity onto the current sandbox vault', () => {
    const oldSettings = mobileAppSettingsForVaultPath('/sim/Devices/old-container/Sources/PoutineVault', sceneWindowId)
    const next = mobileSettingsForVaultPath('/sim/Devices/new-container/Sources/PoutineVault', {
      ...oldSettings,
      windows: {
        [sceneWindowId]: {
          id: sceneWindowId,
          vaultId: oldSettings.vaultId,
          sidebarWidth: 333,
          groups: [{
            id: 'group_1',
            width: 100,
            activeTabId: 'utility:settings',
            tabs: [{ id: 'utility:settings', type: 'utility', objectId: 'settings' }],
          }],
        },
      },
    }, sceneWindowId)

    expect(next.vaultPath).toBe('/sim/Devices/new-container/Sources/PoutineVault')
    expect(next.vaultRecord).toMatchObject({
      path: '/sim/Devices/new-container/Sources/PoutineVault',
      name: 'PoutineVault',
    })
    expect(next.vaults[String(next.vaultId)]).toMatchObject({
      path: '/sim/Devices/new-container/Sources/PoutineVault',
    })
    expect(Object.values(next.vaults).map((vault) => vault?.path)).not.toContain('/sim/Devices/old-container/Sources/PoutineVault')
    expect(next.windows[sceneWindowId]).toMatchObject({
      vaultId: next.vaultId,
    })
    expect(next.windows[sceneWindowId]).not.toHaveProperty('sidebarWidth')
    expect(next).not.toHaveProperty('windowScene')
  })

  it('keeps the registry records of the vaults the window has mounted (M2), and only those', () => {
    const current = mobileAppSettingsForVaultPath('/mock/Poutine', sceneWindowId)
    const next = mobileSettingsForVaultPath('/mock/Poutine', {
      ...current,
      vaults: {
        ...(current.vaults as Record<string, unknown>),
        vault_work: { id: 'vault_work', name: 'Work', path: '/mock/Work' },
        vault_stale: { id: 'vault_stale', name: 'Old', path: '/sim/old/Old' },
      },
      windows: { [sceneWindowId]: { id: sceneWindowId, vaultId: current.vaultId, vaultIds: [current.vaultId, 'vault_work'], groups: [] } },
    }, sceneWindowId)

    expect(Object.keys(next.vaults).sort()).toEqual([String(next.vaultId), 'vault_work'].sort())
    expect(at(next.windows, sceneWindowId).vaultIds).toEqual([next.vaultId, 'vault_work'])
  })
})

const mocks = vi.hoisted(() => {
  const commitVault = vi.fn().mockResolvedValue({ ok: true, reason: 'save' })
  const writeFile = vi.fn().mockResolvedValue({ ok: true })
  const writeBinaryFile = vi.fn().mockResolvedValue({ ok: true })
  const appendFile = vi.fn().mockResolvedValue({ ok: true })
  const deleteFile = vi.fn().mockResolvedValue({ ok: true })
  const moveFile = vi.fn().mockResolvedValue({ ok: true })

  const PoutineVaultMock = {
    bootstrap: vi.fn(),
    chooseVault: vi.fn(),
    getVaultRoot: vi.fn(),
    getWindowIdentity: vi.fn().mockResolvedValue({ windowId: 'ios_scene_primary', sceneId: 'scene.primary', platform: 'ios' }),
    getDeviceKind: vi.fn(),
    getDeviceInfo: vi.fn(),
    readFile: vi.fn(),
    readBinaryFile: vi.fn(),
    fileExists: vi.fn(),
    writeFile,
    writeBinaryFile,
    pickSourceFile: vi.fn(),
    appendFile,
    deleteFile,
    moveFile,
    fileBatch: vi.fn(),
    pathExists: vi.fn(),
    listFiles: vi.fn(),
    listMarkdown: vi.fn(),
    listChatFiles: vi.fn(),
    indexVaultReady: vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true, vaultId: 'vault_primary', readErrors: [] })),
    indexVaultIndexed: vi.fn(async (): Promise<{ indexed: unknown }> => ({ indexed: null })),
    rebuildVaultIndex: vi.fn(async (): Promise<{ indexed: unknown }> => ({ indexed: null })),
    indexedCopyOriginal: vi.fn(async (): Promise<{ root: string | null }> => ({ root: null })),
    mountVault: vi.fn(async ({ root }: { root: string }): Promise<{ ok: boolean; root: string; readOnly?: string }> => ({ ok: true, root })),
    unmountVault: vi.fn().mockResolvedValue({ ok: true }),
    backupVaultGitRepo: vi.fn(),
    gitRepoBackupStatus: vi.fn(),
    listVaultGitRepoArchives: vi.fn(),
    extractVaultGitRepoArchive: vi.fn(),
    clearCustomBackupFolder: vi.fn(),
    restoreVaultGitRepoArchiveExtract: vi.fn(),
    restoreVaultGitRepoArchiveExtractFresh: vi.fn(),
    deleteVaultGitRepoItem: vi.fn().mockResolvedValue({ ok: true }),
    addListener: vi.fn(async (eventName: string, listenerFunc: (data: unknown) => void) => {
      void eventName
      void listenerFunc
      return {
        remove: vi.fn(),
      }
    }),
  }

  const PoutineGitMock = {
    commitVault,
    vaultHistory: vi.fn(),
    fileHistory: vi.fn(),
    fileAtRevision: vi.fn(),
    restoreFileVersion: vi.fn(),
    vaultCommitHealth: vi.fn(),
    retryVaultCommits: vi.fn(),
    pendingCloudDeletionQuestions: vi.fn(async () => ({ questions: [] as unknown[] })),
    answerCloudDeletionQuestion: vi.fn(),
    dismissCloudDeletionQuestion: vi.fn(),
    addListener: vi.fn<(eventName: string, listener: (data: unknown) => void) => Promise<{ remove: () => void }>>(async () => ({ remove: vi.fn() })),
  }
  const PoutineDialogMock = {
    confirmDestructive: vi.fn().mockResolvedValue({ confirmed: true }),
    approvedConnectOrigins: vi.fn().mockResolvedValue({ origins: [] }),
    approveConnectOrigin: vi.fn().mockResolvedValue({ approved: false }),
  }
  const PoutineSpeechMock = {
    getPermissionState: vi.fn().mockResolvedValue({ canRecord: true, speechStatus: 'authorized', microphoneStatus: 'granted' }),
    requestPermission: vi.fn().mockResolvedValue({ granted: true, speechStatus: 'authorized', microphoneStatus: 'granted' }),
    startStreaming: vi.fn().mockResolvedValue({ ok: true }),
    stopStreaming: vi.fn().mockResolvedValue({ ok: true }),
    getEngineAvailability: vi.fn().mockResolvedValue({ engine: 'apple-speechanalyzer', state: 'ready', languages: ['en-US'], managedBySystem: true }),
    prepareEngine: vi.fn().mockResolvedValue({ ok: true }),
    retryRecordedTranscription: vi.fn().mockResolvedValue({ text: 'retried', accepted: true }),
    discardRecordedTranscription: vi.fn().mockResolvedValue({ ok: true }),
    failedRecordedTranscriptions: vi.fn().mockResolvedValue({ items: [{ retryId: 'retry-1', createdAt: '2026-11-09T10:00:00Z' }, { retryId: 'retry-2', createdAt: '2026-11-09T10:05:00Z' }] }),
    stopRecordingAndTranscribe: vi.fn().mockResolvedValue({ text: 'stopped', accepted: true }),
    addListener: vi.fn(async (eventName: string, listenerFunc: (data: unknown) => void) => {
      void eventName
      void listenerFunc
      return {
        remove: vi.fn(),
      }
    }),
  }
  const PoutineBluetoothMock = {
    startDiscovery: vi.fn().mockResolvedValue({ ok: true }),
    startSyncTransport: vi.fn().mockResolvedValue({ ok: true }),
    stopDiscovery: vi.fn().mockResolvedValue({ ok: true }),
    syncWithPeer: vi.fn().mockResolvedValue({ status: 'success', conflicts: [] }),
    sendPairingResponse: vi.fn().mockResolvedValue({ ok: true }),
    notifyUnpair: vi.fn().mockResolvedValue({ ok: true }),
    addListener: vi.fn(async (eventName: string, listenerFunc: (data: Record<string, unknown>) => void) => {
      void eventName
      void listenerFunc
      return {
        remove: vi.fn(),
      }
    }),
  }
  const PoutineSecurityMock = {
    openSettings: vi.fn().mockResolvedValue({ ok: true }),
    generateDeviceKeyPair: vi.fn().mockResolvedValue({ publicKey: 'generated-native-public-key', keyAgreementPublicKey: 'generated-native-sync-key' }),
    getDevicePublicKey: vi.fn().mockResolvedValue({ publicKey: 'native-public-key', keyAgreementPublicKey: 'native-sync-key' }),
    listPairedDevices: vi.fn().mockResolvedValue({ devices: [] }),
    clearPairedDevices: vi.fn().mockResolvedValue({ ok: true }),
    pairDevice: vi.fn().mockResolvedValue({ ok: true }),
    revokeDevice: vi.fn().mockResolvedValue({ ok: true }),
  }
  const PoutineSyncMock = {
    getSyncHealth: vi.fn().mockResolvedValue({}),
    listConflicts: vi.fn().mockResolvedValue({ conflicts: [] }),
    resolveConflict: vi.fn().mockResolvedValue({ ok: true }),
    promoteCopy: vi.fn().mockResolvedValue({ ok: true }),
    discardCopy: vi.fn().mockResolvedValue({ ok: true }),
    addListener: vi.fn(async (eventName: string, listenerFunc: (data: Record<string, unknown>) => void) => {
      void eventName
      void listenerFunc
      return {
        remove: vi.fn(),
      }
    }),
  }
  const PoutineLanSyncMock = {
    addRepo: vi.fn(async ({ repoPath }: { repoPath: string }) => ({ ok: true, repoPath, vaultId: 'vault_home' })),
    removeRepo: vi.fn().mockResolvedValue({ ok: true }),
    forgetRepo: vi.fn().mockResolvedValue({ ok: true }),
    syncWithPeer: vi.fn().mockResolvedValue({ status: 'complete', conflicts: [] }),
    deleteRemoteToken: vi.fn().mockResolvedValue({ ok: true }),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  }
  const PoutineImageMock = {
    fetchRemote: vi.fn(),
    recognizePage: vi.fn(),
    correctDocument: vi.fn(),
    capturePages: vi.fn(),
  }
  const PoutineShareMock = {
    share: vi.fn().mockResolvedValue({ completed: true }),
    previewFile: vi.fn().mockResolvedValue({ presented: true }),
    canPreviewFile: vi.fn().mockResolvedValue({ previewable: true }),
    shareFile: vi.fn().mockResolvedValue({ completed: true }),
  }

  const PoutineProviderMock = {
    providerKeyStatus: vi.fn(),
    setProviderKey: vi.fn().mockResolvedValue({ saved: true }),
    send: vi.fn(),
  }

  return { PoutineProviderMock, commitVault, writeFile, writeBinaryFile, deleteFile, moveFile, PoutineVaultMock, PoutineGitMock, PoutineDialogMock, PoutineSpeechMock, PoutineBluetoothMock, PoutineSecurityMock, PoutineSyncMock, PoutineShareMock, PoutineLanSyncMock, PoutineImageMock }
})

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => {
    if (name === 'PoutineVault') return mocks.PoutineVaultMock
    if (name === 'PoutineGit') return mocks.PoutineGitMock
    if (name === 'PoutineDialog') return mocks.PoutineDialogMock
    if (name === 'PoutineSpeech') return mocks.PoutineSpeechMock
    if (name === 'PoutineBluetooth') return mocks.PoutineBluetoothMock
    if (name === 'PoutineSecurity') return mocks.PoutineSecurityMock
    if (name === 'PoutineSync') return mocks.PoutineSyncMock
    if (name === 'PoutineShare') return mocks.PoutineShareMock
    if (name === 'PoutineLanSync') return mocks.PoutineLanSyncMock
    if (name === 'PoutineImage') return mocks.PoutineImageMock
    if (name === 'PoutineProvider') return mocks.PoutineProviderMock
    return {}
  }),
}))

// The real @capacitor/core installs a `Capacitor` bridge global; this fake iOS host
// registers every plugin (isNativePluginAvailable, APP-3, reads that bridge).
vi.stubGlobal('Capacitor', { isPluginAvailable: () => true })

import { CapacitorPlatformApi } from './capacitorPlatformApi'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { at } from '../test/at';

/** How a PoutineVault rejection reaches JS: Capacitor copies the plugin's reject code onto the error. */
function nativeMissingFile(localizedDescription: string) {
  return Object.assign(new Error(localizedDescription), { code: 'ENOENT' })
}

describe('CapacitorPlatformApi auto-commit', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  function makeApi() {
    const api = new CapacitorPlatformApi()
    // @ts-expect-error private field access for test setup
    api._vaultRoot = '/vault'
    return api
  }

  /** The listener the next PoutineGit.addListener registers: `send` is a native event. */
  function nextGitListener() {
    const native: { send?: (data: unknown) => void } = {}
    mocks.PoutineGitMock.addListener.mockImplementationOnce(async (_eventName: string, listener: (data: unknown) => void) => {
      native.send = listener
      return { remove: vi.fn() }
    })
    return native
  }

  async function flushCommitQueue() {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  }

  type NativeFilesChanged = { root?: string; source?: string; jobId?: number; changes?: Array<{ relativePath?: string; event?: string; contentHash?: string }> }

  /** The adapter's one `vaultFilesChanged` subscription (a native write-queue job's paths). */
  async function captureNativeVaultFilesChangedListener() {
    let listener: ((data: NativeFilesChanged) => void) | undefined
    const remove = vi.fn()
    mocks.PoutineVaultMock.addListener.mockImplementationOnce(async (eventName, listenerFunc) => {
      expect(eventName).toBe('vaultFilesChanged')
      listener = listenerFunc as typeof listener
      return { remove }
    })
    return {
      emit(data: NativeFilesChanged) {
        listener?.(data)
      },
      remove,
      ready: async () => { await Promise.resolve() },
    }
  }

  it('opens mobile app settings without writing vault files or scheduling commits', async () => {
    mocks.PoutineVaultMock.bootstrap.mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      if (path === 'settings/app-settings.json') return { content: JSON.stringify(mobileSettingsForVaultPath('/vault', { theme: 'system' }, sceneWindowId)) }
      if (path === 'settings/session-state.json') return { content: JSON.stringify({ windows: {} }) }
      throw new Error(`Unexpected path: ${path}`)
    })
    const api = new CapacitorPlatformApi()

    await api.readAppSettings()
    await flushCommitQueue()

    expect(mocks.PoutineVaultMock.readFile).toHaveBeenCalledWith({ path: 'settings/app-settings.json', root: '/vault' })
    expect(mocks.PoutineVaultMock.writeFile).not.toHaveBeenCalled()
    expect(mocks.commitVault).not.toHaveBeenCalled()
  })

  it('moves the vault\'s device-local settings to the id it took when a joined vault_join arrives', async () => {
    mocks.PoutineVaultMock.bootstrap.mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      if (path === 'settings/app-settings.json') return { content: JSON.stringify({ ...mobileSettingsForVaultPath('/vault', {}, sceneWindowId), currentUserByVault: { vault_mine: 'person_kim' } }) }
      if (path === 'settings/session-state.json') return { content: JSON.stringify({ windows: {} }) }
      if (path === 'settings/settings.yaml') return { content: 'format: poutine.settings.v1\nvaultId: vault_peer\n' }
      throw new Error(`Unexpected path: ${path}`)
    })
    const api = new CapacitorPlatformApi()
    await api.readAppSettings()
    const listener = (mocks.PoutineLanSyncMock.addListener.mock.calls as unknown as [string, (data: unknown) => void][]).find(([name]) => name === 'lanSyncEvent')?.[1]

    listener?.({ kind: 'vault_join', errorCode: 'joined', repoPath: '/vault', vaultIdAdoption: { previousVaultId: 'vault_mine', vaultId: 'vault_peer' } })

    await vi.waitFor(() => expect(mocks.PoutineVaultMock.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'settings/app-settings.json' })))
    const written = (mocks.PoutineVaultMock.writeFile.mock.calls as unknown as [{ path: string; content: string }][]).find(([call]) => call.path === 'settings/app-settings.json')?.[0]
    expect(JSON.parse(written?.content ?? '{}').currentUserByVault).toEqual({ vault_peer: 'person_kim' })
    expect(mocks.PoutineLanSyncMock.deleteRemoteToken).toHaveBeenCalledWith({ vaultKey: 'vault_mine' })
  })

  it('keeps a damaged app settings file aside and reports it (ST3), then refuses writes to a file it could not keep aside', async () => {
    mocks.PoutineVaultMock.bootstrap
      .mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
      .mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      if (path === 'settings/app-settings.json') return { content: '{"theme": ' }
      throw new Error(`not found: ${path}`)
    })
    const api = new CapacitorPlatformApi()
    await api.readAppSettings()
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringMatching(/^settings\/app-settings\.damaged-.+\.json$/u), content: '{"theme": ' }))
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenCalledWith({ path: 'settings/app-settings.json', root: '/vault', content: '{}\n' })
    await expect(api.appSettingsRecovery()).resolves.toMatchObject({ state: 'started_empty', file: 'app-settings.json' })
    // Reported once: asking again (a remount) does not bring the notice back.
    await expect(api.appSettingsRecovery()).resolves.toEqual({ state: 'none' })

    mocks.PoutineVaultMock.writeFile.mockRejectedValueOnce(new Error('disk full'))
    const blocked = new CapacitorPlatformApi()
    await blocked.readAppSettings()
    await expect(blocked.appSettingsRecovery()).resolves.toMatchObject({ state: 'blocked' })
    await expect(blocked.appSettingsRecovery()).resolves.toMatchObject({ state: 'blocked' })
    await expect(blocked.writeAppSettings({ theme: 'dark' })).rejects.toThrow(/could not be kept aside/u)
  })

  it('uses native scene identity for mobile app settings window state', async () => {
    mocks.PoutineVaultMock.bootstrap.mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
    mocks.PoutineVaultMock.getWindowIdentity.mockResolvedValueOnce({
      windowId: 'ios_scene_secondary',
      sceneId: 'scene.secondary',
      platform: 'ios',
    })
    mocks.PoutineVaultMock.readFile.mockImplementation(async () => {
      throw new Error('missing settings')
    })
    const api = new CapacitorPlatformApi()

    const settings = await api.readAppSettings()

    expect(settings.windowId).toBe('ios_scene_secondary')
    expect(settings.lastFocusedWindowId).toBe('ios_scene_secondary')
    expect(settings.windows).toMatchObject({
      ios_scene_secondary: {
        id: 'ios_scene_secondary',
        vaultId: settings.vaultId,
      },
    })
  })

  it('writeFileIfUnchanged lets the native write job compare the file on disk (STORE-9)', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.writeFile.mockResolvedValueOnce({ ok: false, reason: 'changed', currentRevision: contentRevision('external edit') })
    await expect(api.writeFileIfUnchanged('/vault/note/note_abc.md', 'in-app', contentRevision('what the app read')))
      .resolves.toEqual({ ok: false, reason: 'changed', currentRevision: contentRevision('external edit') })
    // One native call: the check and the write run in one queue job, nothing can slip between.
    expect(mocks.PoutineVaultMock.readFile).not.toHaveBeenCalled()
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'note/note_abc.md', content: 'in-app', root: '/vault', expectedRevision: contentRevision('what the app read') })
    await flushCommitQueue()
    expect(mocks.commitVault).not.toHaveBeenCalled()

    await expect(api.writeFileIfUnchanged('/vault/note/note_abc.md', 'in-app', contentRevision('what the app read'))).resolves.toEqual({ ok: true })
    await flushCommitQueue()
    expect(mocks.commitVault).toHaveBeenCalledOnce()

    // `null` is create-only.
    mocks.PoutineVaultMock.writeFile.mockResolvedValueOnce({ ok: false, reason: 'exists', currentRevision: contentRevision('existing person') })
    await expect(api.writeFileIfUnchanged('/vault/person/person_a.toml', 'new', null)).resolves.toMatchObject({ ok: false, reason: 'exists' })
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'person/person_a.toml', content: 'new', root: '/vault', createOnly: true })
  })

  it('writeFileIfUnchanged never creates over a file the native job cannot read (READ-2)', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.writeFile.mockRejectedValueOnce(new Error('The file person/person_a.toml exists but can\'t be read, so it was not overwritten.'))
    await expect(api.writeFileIfUnchanged('/vault/person/person_a.toml', 'new', null)).rejects.toThrow(/can't be read/)
    await flushCommitQueue()
    expect(mocks.commitVault).not.toHaveBeenCalled()
  })

  it('a missing file is absent by the iOS plugin\'s ENOENT code, in any language; other errors are unreadable (READ-2)', async () => {
    const api = makeApi()
    const rejection = async () => api.readFile('/vault/settings/settings.yaml').then(() => null, (error: unknown) => error)

    // A non-English device: Foundation's localized description carries no English wording.
    mocks.PoutineVaultMock.readFile.mockRejectedValueOnce(nativeMissingFile('Le fichier « settings.yaml » est introuvable.'))
    expect(isMissingFileError(await rejection())).toBe(true)

    // English wording without the code is not proof of absence.
    mocks.PoutineVaultMock.readFile.mockRejectedValueOnce(new Error('The file “settings.yaml” couldn’t be opened because there is no such file.'))
    expect(isMissingFileError(await rejection())).toBe(false)
    mocks.PoutineVaultMock.readFile.mockRejectedValueOnce(new Error('Mounted vault not found'))
    expect(isMissingFileError(await rejection())).toBe(false)
  })

  it('runs the native vault-open format gate for the primary too and passes its read-only banner on (IN10)', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.mountVault.mockResolvedValueOnce({ ok: true, root: '/vault', readOnly: 'Saved by a different Poutine version (format x). Update Poutine.' })
    await expect(api.watchVault('/vault')).resolves.toEqual({ ok: true, readOnly: 'Saved by a different Poutine version (format x). Update Poutine.' })
    expect(mocks.PoutineVaultMock.mountVault).toHaveBeenCalledWith({ root: '/vault' })
    // The primary is not a mounted extra: unwatching it unmounts nothing.
    await api.unwatchVault('/vault')
    expect(mocks.PoutineVaultMock.unmountVault).not.toHaveBeenCalled()
  })

  it('answers the leftovers the bootstrap\'s restore recovery left on the primary\'s first watch only (S18f)', async () => {
    const leftovers = { folder: '/vault/.poutine/restore-leftovers/2026-10-25', count: 2 }
    // Earlier tests queue answers the memoized bootstrap never takes.
    mocks.PoutineVaultMock.bootstrap.mockReset()
    mocks.PoutineVaultMock.bootstrap.mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true, restoreLeftovers: leftovers })
    // A fresh module: the bootstrap is memoized once per page load.
    vi.resetModules()
    const fresh = await import('./capacitorPlatformApi')
    await fresh.bootstrapMobileVault()
    const api = new fresh.CapacitorPlatformApi()
    // @ts-expect-error private field access for test setup
    api._vaultRoot = '/vault'
    await expect(api.watchVault('/vault')).resolves.toEqual({ ok: true, restoreLeftovers: leftovers })
    await expect(api.watchVault('/vault')).resolves.toEqual({ ok: true })
  })

  it('multi-vault runtime: routes a mounted vault\'s file, list, index and commit calls to it by root', async () => {
    const api = makeApi()
    // A refused mount answers the plugin's typed reason code; an unnamed one is `io` (SE3).
    mocks.PoutineVaultMock.mountVault.mockRejectedValueOnce(Object.assign(new Error('The bookmark no longer resolves.'), { code: 'bookmark-stale' }))
    await expect(api.watchVault('/vaults/Home')).resolves.toEqual({ ok: false, reason: 'bookmark-stale' })
    mocks.PoutineVaultMock.mountVault.mockRejectedValueOnce(new Error('Vault /vaults/Home is not mounted.'))
    await expect(api.watchVault('/vaults/Home')).resolves.toEqual({ ok: false, reason: 'io' })
    await expect(api.watchVault('/vaults/Home')).resolves.toEqual({ ok: true })
    expect(mocks.PoutineVaultMock.mountVault).toHaveBeenCalledWith({ root: '/vaults/Home' })

    await api.writeFile('/vaults/Home/task/task_home.md', 'home')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_home.md', content: 'home', root: '/vaults/Home' })
    await flushCommitQueue()
    expect(mocks.commitVault).toHaveBeenLastCalledWith({ reason: 'save', root: '/vaults/Home' })
    mocks.PoutineVaultMock.readFile.mockResolvedValueOnce({ content: 'x' })
    await api.readFile('/vaults/Home/note/note_a.md')
    expect(mocks.PoutineVaultMock.readFile).toHaveBeenLastCalledWith({ path: 'note/note_a.md', root: '/vaults/Home' })
    mocks.PoutineVaultMock.listMarkdown.mockResolvedValueOnce({ files: [] })
    await api.listMarkdown('/vaults/Home/')
    expect(mocks.PoutineVaultMock.listMarkdown).toHaveBeenLastCalledWith({ root: '/vaults/Home' })
    await api.indexServiceVaultReady('/vaults/Home')
    expect(mocks.PoutineVaultMock.indexVaultReady).toHaveBeenLastCalledWith({ root: '/vaults/Home' })
    await api.deleteFile('/vaults/Home/task/task_home.md')
    expect(mocks.PoutineVaultMock.deleteFile).toHaveBeenLastCalledWith({ path: 'task/task_home.md', root: '/vaults/Home' })

    // The primary vault's calls name it too: native never resolves a path against the current primary.
    await api.writeFile('/vault/task/task_main.md', 'main')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_main.md', content: 'main', root: '/vault' })
    mocks.PoutineVaultMock.listMarkdown.mockResolvedValueOnce({ files: [] })
    await api.listMarkdown('/vault')
    expect(mocks.PoutineVaultMock.listMarkdown).toHaveBeenLastCalledWith({ root: '/vault' })

    // Unmounted: its paths are outside every vault again.
    await api.unwatchVault('/vaults/Home')
    expect(mocks.PoutineVaultMock.unmountVault).toHaveBeenCalledWith({ root: '/vaults/Home' })
    await expect(api.writeFile('/vaults/Home/task/task_home.md', 'late')).rejects.toThrow(/outside vault root/u)
  })

  // The device index owner (READ-6): every call names the vault by root (the primary too).
  it('asks the native device index owner about a vault, for the primary or a mounted vault', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.indexVaultReady.mockResolvedValueOnce({ ok: true, vaultId: 'vault_primary', readErrors: [{ path: 'task/task_x.toml', message: 'bad' }] })
    await expect(api.indexServiceVaultReady('/vault')).resolves.toEqual({ ok: true, vaultId: 'vault_primary', readErrors: [{ path: 'task/task_x.toml', message: 'bad' }] })
    expect(mocks.PoutineVaultMock.indexVaultReady).toHaveBeenLastCalledWith({ root: '/vault' })
    mocks.PoutineVaultMock.indexVaultIndexed.mockResolvedValueOnce({ indexed: { vaultId: 'vault_primary', indexVersion: 3, changed: 1 } })
    await expect(api.indexServiceIndexed('/vault')).resolves.toEqual({ vaultId: 'vault_primary', indexVersion: 3, changed: 1 })

    await api.watchVault('/vaults/Home')
    await expect(api.rebuildVaultInIndexService('/vaults/Home')).resolves.toBeNull()
    expect(mocks.PoutineVaultMock.rebuildVaultIndex).toHaveBeenLastCalledWith({ root: '/vaults/Home' })
    mocks.PoutineVaultMock.indexedCopyOriginal.mockResolvedValueOnce({ root: '/vault' })
    await expect(api.indexedCopyOriginal('vault_primary', '/vaults/Home')).resolves.toBe('/vault')
    expect(mocks.PoutineVaultMock.indexedCopyOriginal).toHaveBeenLastCalledWith({ vaultId: 'vault_primary', root: '/vaults/Home' })
  })

  // Wave 7 (iPhone): native lists answer vault-relative paths; the full-vault loader reads
  // each listed path back with readFile, which resolves a relative path in the PRIMARY vault —
  // so a mounted vault's objects failed ("no such file") or were read from the wrong vault.
  it('multi-vault runtime: lists a mounted vault\'s files as paths that read back from that vault', async () => {
    const api = makeApi()
    await api.watchVault('/vaults/Home')
    mocks.PoutineVaultMock.listMarkdown.mockResolvedValueOnce({ files: [{ path: 'task/task_home.toml', updatedAt: 'x' }] })
    const files = await api.listMarkdown('/vaults/Home')
    mocks.PoutineVaultMock.readFile.mockResolvedValueOnce({ content: 'x' })
    await api.readFile(at(files, 0).path)
    expect(mocks.PoutineVaultMock.readFile).toHaveBeenLastCalledWith({ path: 'task/task_home.toml', root: '/vaults/Home' })
    mocks.PoutineVaultMock.listFiles.mockResolvedValueOnce({ files: [{ path: 'note/note_a.md', updatedAt: 'x' }] })
    expect(at((await api.listFiles('/vaults/Home')), 0).path).toBe('/vaults/Home/note/note_a.md')
    // The primary keeps native relative paths.
    mocks.PoutineVaultMock.listMarkdown.mockResolvedValueOnce({ files: [{ path: 'task/task_main.toml', updatedAt: 'x' }] })
    expect(at((await api.listMarkdown('/vault')), 0).path).toBe('task/task_main.toml')
  })

  it('multi-vault runtime: gives a mounted vault its own LAN engine and routes its syncs by repoPath', async () => {
    const api = makeApi()
    await api.watchVault('/vaults/Home')
    await expect(api.lanSyncMountRepo('/vaults/Home')).resolves.toMatchObject({ ok: true })
    expect(mocks.PoutineLanSyncMock.addRepo).toHaveBeenCalledWith({ repoPath: '/vaults/Home' })
    await api.lanSyncCommand({ id: 'c1', command: 'sync', deviceId: 'mac', repoPath: '/vaults/Home', reason: 'auto' })
    expect(mocks.PoutineLanSyncMock.syncWithPeer).toHaveBeenLastCalledWith({ deviceId: 'mac', repoPath: '/vaults/Home' })
    await api.lanSyncCommand({ id: 'c2', command: 'sync', deviceId: 'mac', reason: 'auto' })
    expect(mocks.PoutineLanSyncMock.syncWithPeer).toHaveBeenLastCalledWith({ deviceId: 'mac' })
    await api.lanSyncUnmountRepo('/vaults/Home')
    expect(mocks.PoutineLanSyncMock.removeRepo).toHaveBeenCalledWith({ repoPath: '/vaults/Home' })
    // L2321: removing the vault from the list also forgets its device-local vault id (VaultIdentity.forget in the plugin).
    await api.lanSyncForgetRepo('/vaults/Home')
    expect(mocks.PoutineLanSyncMock.forgetRepo).toHaveBeenCalledWith({ repoPath: '/vaults/Home' })
  })

  it('queues a git commit after writeFile completes', async () => {
    const api = makeApi()

    await api.writeFile('/vault/task/task_abc.toml', 'content')
    await flushCommitQueue()

    expect(mocks.commitVault).toHaveBeenCalledOnce()
    expect(mocks.commitVault).toHaveBeenCalledWith({ reason: 'save', root: '/vault' })
  })

  it('iOS Files picker: returns the vault staging copy to be moved into place, or null when cancelled', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.pickSourceFile.mockResolvedValueOnce({ cancelled: false, path: '.poutine/picked/u1/Scan 1.pdf', fileName: 'Scan 1.pdf', byteSize: 42 })
    await expect(api.pickSourceFile()).resolves.toEqual({ path: '/vault/.poutine/picked/u1/Scan 1.pdf', fileName: 'Scan 1.pdf', byteSize: 42, stagedInVault: true })
    mocks.PoutineVaultMock.pickSourceFile.mockResolvedValueOnce({ cancelled: true })
    await expect(api.pickSourceFile()).resolves.toBeNull()
  })

  it('uses the native binary file bridge for binary reads and writes', async () => {
    const api = makeApi()
    const bytes = new Uint8Array([0, 255, 128, 65])
    mocks.PoutineVaultMock.readBinaryFile.mockResolvedValueOnce({ data: btoa(String.fromCharCode(...bytes)) })

    await api.writeBinaryFile('/vault/note/assets/note_abc/image.webp', bytes)
    // A Uint8Array over Capacitor's bridge, not a plain number[] — avoids the
    // ~8x-per-byte structured-clone overhead of a JS number array for large
    // files (reports/data-views.md finding 14).
    const read = await api.readBinaryFile('/vault/note/assets/note_abc/image.webp')
    expect(read).toBeInstanceOf(Uint8Array)
    expect(read).toEqual(bytes)
    await flushCommitQueue()

    expect(mocks.PoutineVaultMock.writeBinaryFile).toHaveBeenCalledOnce()
    expect(mocks.PoutineVaultMock.writeBinaryFile).toHaveBeenCalledWith({
      path: 'note/assets/note_abc/image.webp',
      data: btoa(String.fromCharCode(...bytes)),
      root: '/vault',
    })
    expect(mocks.PoutineVaultMock.writeFile).not.toHaveBeenCalled()
    expect(mocks.PoutineVaultMock.readBinaryFile).toHaveBeenCalledWith({
      path: 'note/assets/note_abc/image.webp',
      root: '/vault',
    })
    expect(mocks.PoutineVaultMock.readFile).not.toHaveBeenCalled()
    expect(mocks.commitVault).toHaveBeenCalledOnce()
  })

  it('asks the native plugin whether a file exists, without reading its bytes', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.fileExists.mockResolvedValueOnce({ exists: true })
    await expect(api.fileExists('/vault/note/assets/note_abc/image.webp')).resolves.toBe(true)
    mocks.PoutineVaultMock.fileExists.mockResolvedValueOnce({ exists: false })
    await expect(api.fileExists('/vault/note/assets/note_abc/missing.webp')).resolves.toBe(false)
    expect(mocks.PoutineVaultMock.fileExists).toHaveBeenNthCalledWith(1, { path: 'note/assets/note_abc/image.webp', root: '/vault' })
    expect(mocks.PoutineVaultMock.fileExists).toHaveBeenNthCalledWith(2, { path: 'note/assets/note_abc/missing.webp', root: '/vault' })
    expect(mocks.PoutineVaultMock.readBinaryFile).not.toHaveBeenCalled()
    expect(mocks.commitVault).not.toHaveBeenCalled()
  })

  it('queues a git commit after appendFile and forwards the native job\'s change batch', async () => {
    const nativeFilesChanged = await captureNativeVaultFilesChangedListener()
    const api = makeApi()
    const onChange = vi.fn()
    const unsubscribe = api.onVaultChanged(onChange)
    await nativeFilesChanged.ready()

    await api.appendFile('/vault/chat/chat_260509_120000_0a0a.jsonl', '{"id":"msg_00000001"}\n')
    nativeFilesChanged.emit({
      root: '/vault',
      source: 'local-native',
      jobId: 7,
      changes: [{ relativePath: 'chat/chat_260509_120000_0a0a.jsonl', event: 'change', contentHash: 'abc123' }],
    })
    unsubscribe()
    await flushCommitQueue()

    expect(mocks.PoutineVaultMock.appendFile).toHaveBeenCalledWith({
      path: 'chat/chat_260509_120000_0a0a.jsonl',
      content: '{"id":"msg_00000001"}\n',
      root: '/vault',
    })
    expect(onChange).toHaveBeenCalledWith('/vault', [{
      root: '/vault',
      relativePath: 'chat/chat_260509_120000_0a0a.jsonl',
      event: 'change',
      contentHash: 'abc123',
      generation: 7,
      source: 'local-native',
    }])
    expect(nativeFilesChanged.remove).toHaveBeenCalledOnce()
    expect(mocks.commitVault).toHaveBeenCalledOnce()
  })

  it('normalizes native change paths to the vault root and drops app-internal runtime files at the boundary', async () => {
    const nativeFilesChanged = await captureNativeVaultFilesChangedListener()
    const api = makeApi()
    const onChange = vi.fn()
    const unsubscribe = api.onVaultChanged(onChange)
    await nativeFilesChanged.ready()
    const root = '/Documents/PoutineVault'

    // A batch of only runtime files (diagnostics, the instance lock) reaches no subscriber.
    nativeFilesChanged.emit({ root, source: 'local-native', jobId: 1, changes: [
      { relativePath: '.poutine/diagnostics/runtime-debug-tail.jsonl', event: 'change' },
      { relativePath: '.poutine/instance-owner.json', event: 'change' },
    ] })
    // A content change reported with the vault root on its path.
    nativeFilesChanged.emit({ root: `${root}/`, source: 'external', jobId: 2, changes: [
      { relativePath: '.poutine/diagnostics/last-action.json', event: 'change' },
      { relativePath: '/task/task_abc.toml', event: 'change' },
    ] })
    unsubscribe()

    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith(root, [{
      root,
      relativePath: 'task/task_abc.toml',
      event: 'change',
      generation: 2,
      source: 'external',
    }])
  })

  it('reports native writers\' files with their source so the web view reindexes them (STORE-2)', async () => {
    const nativeFilesChanged = await captureNativeVaultFilesChangedListener()
    const api = makeApi()
    const onChange = vi.fn()
    api.onVaultChanged(onChange)
    await nativeFilesChanged.ready()

    // A paper editor autosave: the drawing, the sidecar and the TOML as one job.
    nativeFilesChanged.emit({ root: '/vault', source: 'external', jobId: 4, changes: [
      { relativePath: 'paper/paper_a.pkdrawing', event: 'change' },
      { relativePath: 'paper/paper_a.ink.json', event: 'change' },
      { relativePath: 'paper/paper_a.toml', event: 'change' },
    ] })
    // A file restored from history, a payload from an unknown writer, and the removed 'local' name
    // (no native writer sends it; VaultWriteSource is local-native, external or git).
    nativeFilesChanged.emit({ root: '/vault', source: 'git', jobId: 5, changes: [{ relativePath: 'note/note_a.md', event: 'change' }] })
    nativeFilesChanged.emit({ root: '/vault', source: 'mystery', jobId: 6, changes: [{ relativePath: 'note/note_b.md', event: 'unlink' }] })
    nativeFilesChanged.emit({ root: '/vault', source: 'local', jobId: 7, changes: [{ relativePath: 'note/note_c.md', event: 'change' }] })

    expect(onChange).toHaveBeenCalledTimes(4)
    const paperSource = onChange.mock.calls.map(([, changes]) => changes as Array<{ relativePath: string; event: string; source: string }>)
    const paper = at(paperSource, 0)
    const restored = at(paperSource, 1)
    const unknown = at(paperSource, 2)
    const oldLocalName = at(paperSource, 3)
    expect(paper.map((change) => [change.relativePath, change.source])).toEqual([
      ['paper/paper_a.pkdrawing', 'external'],
      ['paper/paper_a.ink.json', 'external'],
      ['paper/paper_a.toml', 'external'],
    ])
    expect(restored[0]).toMatchObject({ relativePath: 'note/note_a.md', source: 'git' })
    expect(unknown[0]).toMatchObject({ relativePath: 'note/note_b.md', event: 'unlink', source: 'unknown' })
    expect(oldLocalName[0]).toMatchObject({ relativePath: 'note/note_c.md', source: 'unknown' })
  })

  it('moves files through the native write queue and forwards the move as one batch', async () => {
    const nativeFilesChanged = await captureNativeVaultFilesChangedListener()
    const api = makeApi()
    const onChange = vi.fn()
    const unsubscribe = api.onVaultChanged(onChange)
    await nativeFilesChanged.ready()

    await api.moveFile('/vault/inbox/paper_one.md', '/vault/paper/paper_one.md')
    nativeFilesChanged.emit({ root: '/vault', source: 'local-native', jobId: 9, changes: [
      { relativePath: 'inbox/paper_one.md', event: 'unlink' },
      { relativePath: 'paper/paper_one.md', event: 'change', contentHash: 'moved' },
    ] })
    unsubscribe()
    nativeFilesChanged.emit({ root: '/vault', source: 'local-native', jobId: 10, changes: [{ relativePath: 'task/task_late.toml', event: 'change' }] })
    await flushCommitQueue()

    expect(mocks.PoutineVaultMock.moveFile).toHaveBeenCalledWith({
      fromPath: 'inbox/paper_one.md',
      toPath: 'paper/paper_one.md',
      root: '/vault',
    })
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith('/vault', [
      { root: '/vault', relativePath: 'inbox/paper_one.md', event: 'unlink', generation: 9, source: 'local-native' },
      { root: '/vault', relativePath: 'paper/paper_one.md', event: 'change', contentHash: 'moved', generation: 9, source: 'local-native' },
    ])
    expect(mocks.commitVault).toHaveBeenCalledOnce()
  })

  it('delivers the owner\'s change broadcasts to the web view\'s index port, and stops on close', async () => {
    let indexListener: ((data: unknown) => void) | undefined
    const remove = vi.fn()
    mocks.PoutineVaultMock.addListener.mockImplementationOnce(async (eventName, listenerFunc) => {
      expect(eventName).toBe('indexChanged')
      indexListener = listenerFunc
      return { remove }
    })
    const api = makeApi()
    const port = api.openIndexServicePort()
    const received: unknown[] = []
    port.addEventListener('message', (event) => received.push(event.data))
    port.postMessage({ type: 'subscribe' })
    await vi.waitFor(() => expect(indexListener).toBeDefined())
    indexListener?.({ vaultId: 'vault_primary', indexVersion: 4, changed: [{ kind: 'task', id: 'task_1' }], source: 'queue' })
    expect(received).toEqual([{ type: 'changed', vaultId: 'vault_primary', indexVersion: 4, changed: [{ kind: 'task', id: 'task_1' }], source: 'queue' }])

    port.close()
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce())
    indexListener?.({ vaultId: 'vault_primary', indexVersion: 5, changed: [{ kind: '*' }], source: 'rebuild' })
    expect(received).toHaveLength(1)
  })

  it('delivers the owner\'s already-indexed version when the launch broadcast was missed', async () => {
    mocks.PoutineVaultMock.indexVaultIndexed.mockResolvedValueOnce({
      indexed: { vaultId: 'vault_primary', indexVersion: 4, changed: 2 },
    })
    const api = makeApi()
    const port = api.openIndexServicePort()
    const received: unknown[] = []
    port.addEventListener('message', (event) => received.push(event.data))
    port.postMessage({ type: 'subscribe' })

    await vi.waitFor(() => expect(received).toEqual([
      { type: 'changed', vaultId: 'vault_primary', indexVersion: 4, changed: [{ kind: '*' }], source: 'catch-up' },
    ]))
    expect(mocks.PoutineVaultMock.indexVaultIndexed).toHaveBeenCalledWith({ root: '/vault' })
    expect(mocks.PoutineVaultMock.getVaultRoot).not.toHaveBeenCalled()
  })

  it('asks the native vault root when this window has not stored one yet', async () => {
    mocks.PoutineVaultMock.getVaultRoot.mockResolvedValueOnce({ path: '/native/vault' })
    mocks.PoutineVaultMock.indexVaultIndexed.mockResolvedValueOnce({
      indexed: { vaultId: 'vault_native', indexVersion: 3, changed: 1 },
    })
    const api = new CapacitorPlatformApi()
    const port = api.openIndexServicePort()
    const received: unknown[] = []
    port.addEventListener('message', (event) => received.push(event.data))
    port.postMessage({ type: 'subscribe' })

    await vi.waitFor(() => expect(received).toEqual([
      { type: 'changed', vaultId: 'vault_native', indexVersion: 3, changed: [{ kind: '*' }], source: 'catch-up' },
    ]))
    expect(mocks.PoutineVaultMock.indexVaultIndexed).toHaveBeenCalledWith({ root: '/native/vault' })
  })

  it('does not replay an index version whose batch changed nothing', async () => {
    mocks.PoutineVaultMock.indexVaultIndexed.mockResolvedValueOnce({
      indexed: { vaultId: 'vault_primary', indexVersion: 4, changed: 0 },
    })
    const api = makeApi()
    const port = api.openIndexServicePort()
    const received: unknown[] = []
    port.addEventListener('message', (event) => received.push(event.data))
    port.postMessage({ type: 'subscribe' })

    await vi.waitFor(() => expect(mocks.PoutineVaultMock.indexVaultIndexed).toHaveBeenCalled())
    await flushCommitQueue()
    expect(received).toEqual([])
  })

  it('commits each completed platform save in order', async () => {
    const api = makeApi()

    await api.writeFile('/vault/task/a.toml', 'a')
    await api.writeFile('/vault/task/b.toml', 'b')
    await api.writeFile('/vault/task/c.toml', 'c')
    await flushCommitQueue()

    expect(mocks.commitVault).toHaveBeenCalledTimes(3)
  })

  it('chooses a mobile vault directory and updates the active vault root', async () => {
    mocks.PoutineVaultMock.chooseVault.mockResolvedValueOnce({ path: '/mobile/Sources/ChosenVault' })
    const api = makeApi()

    await expect(api.chooseVault()).resolves.toBe('/mobile/Sources/ChosenVault')
    await api.writeFile('/mobile/Sources/ChosenVault/task/task_abc.toml', 'content')

    expect(mocks.PoutineVaultMock.chooseVault).toHaveBeenCalledWith({ initialPath: '/vault' })
    expect(mocks.writeFile).toHaveBeenCalledWith({ path: 'task/task_abc.toml', content: 'content', root: '/mobile/Sources/ChosenVault' })
  })

  /** Native listeners the platform registers on its first settings read, by event name. */
  async function bootWithVaultListeners() {
    const listeners = new Map<string, (data: Record<string, unknown>) => void>()
    mocks.PoutineVaultMock.addListener.mockImplementation(async (eventName: string, listenerFunc: (data: Record<string, unknown>) => void) => {
      listeners.set(eventName, listenerFunc)
      return { remove: vi.fn() }
    })
    mocks.PoutineVaultMock.bootstrap.mockResolvedValueOnce({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
    mocks.PoutineVaultMock.readFile.mockRejectedValue(new Error('missing'))
    const api = new CapacitorPlatformApi()
    await api.readAppSettings()
    return { api, listeners }
  }

  // Finding: window A chose another vault; window B kept the old root, stripped it from its
  // paths and native resolved them against the NEW primary, so B's autosaves landed in A's vault.
  it('follows another window\'s primary switch and still writes what it shows into the old vault', async () => {
    const { api, listeners } = await bootWithVaultListeners()
    const followed = vi.fn()
    api.onPrimaryVaultChanged(followed)
    // Before it follows, a save names the vault it means.
    await api.writeFile('/vault/task/task_old.toml', 'mine')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_old.toml', content: 'mine', root: '/vault' })

    listeners.get('primaryVaultChanged')?.({ root: '/vaults/New', previousRoot: '/vault', thisWindow: false })
    expect(followed).toHaveBeenCalledWith({ root: '/vaults/New', previousRoot: '/vault' })
    // The app flushes this window's edits after the event: they still go to the old vault…
    await api.writeFile('/vault/task/task_old.toml', 'flushed')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_old.toml', content: 'flushed', root: '/vault' })
    // …and the new primary's paths to the new one.
    await api.writeFile('/vaults/New/task/task_new.toml', 'new')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_new.toml', content: 'new', root: '/vaults/New' })
    // The switch's unwatch of the old vault drops this window's claim on it natively.
    await api.unwatchVault('/vault')
    expect(mocks.PoutineVaultMock.unmountVault).toHaveBeenCalledWith({ root: '/vault' })
    await expect(api.writeFile('/vault/task/task_old.toml', 'late')).rejects.toThrow(/outside vault root/u)

    // The window that chose it switches through its own pick: the event is not followed twice.
    listeners.get('primaryVaultChanged')?.({ root: '/vaults/Third', previousRoot: '/vaults/New', thisWindow: true })
    expect(followed).toHaveBeenCalledOnce()
  })

  it('a restore in any window reaches this window, naming the vault it replaced', async () => {
    const { api, listeners } = await bootWithVaultListeners()
    const replaced = vi.fn()
    api.onVaultReplaced(replaced)
    listeners.get('vaultRestored')?.({ root: '/vault/', backupPath: '/backups/b.tgz' })
    expect(replaced).toHaveBeenCalledWith({ root: '/vault', reason: 'backup-restore', backupPath: '/backups/b.tgz' })
  })

  it('a window that chooses another vault keeps the old one mounted for its flush', async () => {
    mocks.PoutineVaultMock.chooseVault.mockResolvedValueOnce({ path: '/vaults/New', previousRoot: '/vault' })
    const api = makeApi()
    await api.chooseVault()
    await api.writeFile('/vault/task/task_old.toml', 'flushed')
    expect(mocks.PoutineVaultMock.writeFile).toHaveBeenLastCalledWith({ path: 'task/task_old.toml', content: 'flushed', root: '/vault' })
  })

  it('keeps the current mobile vault when directory choosing is cancelled', async () => {
    mocks.PoutineVaultMock.chooseVault.mockResolvedValueOnce({ path: null })
    const api = makeApi()

    await expect(api.chooseVault()).resolves.toBeNull()
    await api.writeFile('/vault/task/task_abc.toml', 'content')

    expect(mocks.writeFile).toHaveBeenCalledWith({ path: 'task/task_abc.toml', content: 'content', root: '/vault' })
  })

  it('keeps mobile file-browser paths relative so native reads do not depend on cached root identity', async () => {
    mocks.PoutineVaultMock.listFiles.mockResolvedValueOnce({
      files: [{ path: 'task/task_abc.toml', updatedAt: '2026-05-31T10:00:00.000Z' }],
    })
    mocks.PoutineVaultMock.readFile.mockResolvedValueOnce({ content: 'task body' })
    const api = makeApi()

    await expect(api.listFiles('/vault')).resolves.toEqual([
      { path: 'task/task_abc.toml', updatedAt: '2026-05-31T10:00:00.000Z' },
    ])
    await expect(api.readFile('task/task_abc.toml')).resolves.toBe('task body')

    expect(mocks.PoutineVaultMock.readFile).toHaveBeenCalledWith({ path: 'task/task_abc.toml', root: '/vault' })
  })

  it('returns the native Bluetooth public key and creates one when missing', async () => {
    const api = makeApi()

    await expect(api.getBluetoothDevicePublicKey()).resolves.toEqual({ publicKey: 'native-public-key', syncKeyAgreementPublicKey: 'native-sync-key' })

    mocks.PoutineSecurityMock.getDevicePublicKey.mockRejectedValueOnce(new Error('Keychain item not found'))
    await expect(api.getBluetoothDevicePublicKey()).resolves.toEqual({ publicKey: 'generated-native-public-key', syncKeyAgreementPublicKey: 'generated-native-sync-key' })
    expect(mocks.PoutineSecurityMock.generateDeviceKeyPair).toHaveBeenCalledOnce()
  })

  it('treats /private iOS file-browser paths as aliases of the active vault root', async () => {
    mocks.PoutineVaultMock.readFile.mockResolvedValueOnce({ content: 'task body' })
    const api = makeApi()
    // @ts-expect-error private field access for iOS alias regression
    api._vaultRoot = '/var/mobile/Containers/Data/Application/app/Sources/PoutineVault'

    await expect(api.readFile('/private/var/mobile/Containers/Data/Application/app/Sources/PoutineVault/task/task_abc.toml')).resolves.toBe('task body')

    expect(mocks.PoutineVaultMock.readFile).toHaveBeenCalledWith({ path: 'task/task_abc.toml', root: '/var/mobile/Containers/Data/Application/app/Sources/PoutineVault' })
  })

  it('bridges mobile git repo archive operations through the native vault plugin', async () => {
    mocks.PoutineVaultMock.backupVaultGitRepo.mockResolvedValueOnce({ ok: true, path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.tgz' })
    mocks.PoutineVaultMock.gitRepoBackupStatus.mockResolvedValueOnce({ ok: true, needsBackup: true, latestCommit: 'abcdef123456', latestCommitAt: '2026-06-03T12:00:00Z', archiveCount: 0 })
    mocks.PoutineVaultMock.listVaultGitRepoArchives
      .mockResolvedValueOnce({ ok: true, archives: [], extracts: [] })
      .mockResolvedValueOnce({
        ok: true,
        archives: [{ name: 'PoutineVault-git-repo-260602-123456.tgz', path: '/mobile/Sources/My Backups/PoutineVault-git-repo-260602-123456.tgz', updatedAt: '', size: 100 }],
        extracts: [],
      })
    mocks.PoutineVaultMock.extractVaultGitRepoArchive.mockResolvedValueOnce({ ok: true, path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked' })
    mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract.mockResolvedValueOnce({
      ok: true,
      backupPath: '/mobile/Sources/PoutineVault-git-repo-260602-123457.tgz',
    })
    mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtractFresh.mockResolvedValueOnce({
      ok: true,
      backupPath: '/mobile/Sources/PoutineVault-git-repo-260602-123458.tgz',
    })
    mocks.PoutineShareMock.share.mockResolvedValueOnce({ completed: true })
    const api = makeApi()

    await expect(api.backupVaultGitRepo('/mobile/Sources/PoutineVault')).resolves.toEqual({ ok: true, path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.tgz' })
    await expect(api.gitRepoBackupStatus('/mobile/Sources/PoutineVault', { sinceHours: 12 })).resolves.toEqual({ ok: true, needsBackup: true, latestCommit: 'abcdef123456', latestCommitAt: '2026-06-03T12:00:00Z', archiveCount: 0 })
    await expect(api.listVaultGitRepoArchives('/mobile/Sources/PoutineVault')).resolves.toEqual({ ok: true, archives: [], extracts: [] })
    await expect(api.extractVaultGitRepoArchive('/mobile/Sources/PoutineVault', '/mobile/Sources/PoutineVault-git-repo-260602-123456.tgz')).resolves.toEqual({ ok: true, path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked' })
    await expect(api.restoreVaultGitRepoArchiveExtract('/mobile/Sources/PoutineVault', '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked')).resolves.toEqual({
      ok: true,
      backupPath: '/mobile/Sources/PoutineVault-git-repo-260602-123457.tgz',
    })
    await expect(api.restoreVaultGitRepoArchiveExtractFresh('/mobile/Sources/PoutineVault', '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked')).resolves.toEqual({
      ok: true,
      backupPath: '/mobile/Sources/PoutineVault-git-repo-260602-123458.tgz',
    })
    await expect(api.openVaultGitRepoArchive('/mobile/Sources/PoutineVault', '/mobile/Sources/My Backups/PoutineVault-git-repo-260602-123456.tgz')).resolves.toEqual({ ok: true })

    expect(mocks.PoutineVaultMock.backupVaultGitRepo).toHaveBeenCalledWith({ root: '/mobile/Sources/PoutineVault' })
    expect(mocks.PoutineVaultMock.gitRepoBackupStatus).toHaveBeenCalledWith({ root: '/mobile/Sources/PoutineVault', sinceHours: 12 })
    expect(mocks.PoutineVaultMock.listVaultGitRepoArchives).toHaveBeenCalledWith({ root: '/mobile/Sources/PoutineVault' })
    expect(mocks.PoutineVaultMock.extractVaultGitRepoArchive).toHaveBeenCalledWith({ path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.tgz', root: '/mobile/Sources/PoutineVault' })
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).toHaveBeenCalledWith({ path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked', root: '/mobile/Sources/PoutineVault' })
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtractFresh).toHaveBeenCalledWith({ path: '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked', root: '/mobile/Sources/PoutineVault' })
    expect(mocks.PoutineShareMock.share).toHaveBeenCalledWith({
      title: 'PoutineVault-git-repo-260602-123456.tgz',
      url: 'file:///mobile/Sources/My%20Backups/PoutineVault-git-repo-260602-123456.tgz',
    })
  })

  it('with two mounted roots, backup and restore of the non-primary root name that root', async () => {
    const api = makeApi()
    // @ts-expect-error private field access for test setup
    api._vaultRoot = '/Users/example/vaults/Primary'
    await api.watchVault('/Users/example/vaults/Notes')

    mocks.PoutineVaultMock.backupVaultGitRepo.mockResolvedValueOnce({ ok: true, path: '/Users/example/backups/notes.tgz' })
    await expect(api.backupVaultGitRepo('/Users/example/vaults/Notes')).resolves.toEqual({ ok: true, path: '/Users/example/backups/notes.tgz' })
    expect(mocks.PoutineVaultMock.backupVaultGitRepo).toHaveBeenCalledWith({ root: '/Users/example/vaults/Notes' })
    expect(mocks.commitVault).toHaveBeenCalledWith({ reason: 'archive git repo', root: '/Users/example/vaults/Notes' })

    mocks.PoutineVaultMock.gitRepoBackupStatus.mockResolvedValueOnce({ ok: true, needsBackup: false, archiveCount: 1 })
    await api.gitRepoBackupStatus('/Users/example/vaults/Notes', { sinceHours: 12 })
    expect(mocks.PoutineVaultMock.gitRepoBackupStatus).toHaveBeenCalledWith({ root: '/Users/example/vaults/Notes', sinceHours: 12 })
    expect(mocks.commitVault).toHaveBeenCalledWith({ reason: 'check git repo backup status', root: '/Users/example/vaults/Notes' })
    expect(mocks.PoutineVaultMock.gitRepoBackupStatus).not.toHaveBeenCalledWith(expect.objectContaining({ root: '/Users/example/vaults/Primary' }))

    mocks.PoutineVaultMock.listVaultGitRepoArchives.mockResolvedValueOnce({ ok: true, archives: [], extracts: [] })
    await api.listVaultGitRepoArchives('/Users/example/vaults/Notes')
    expect(mocks.PoutineVaultMock.listVaultGitRepoArchives).toHaveBeenCalledWith({ root: '/Users/example/vaults/Notes' })

    mocks.PoutineVaultMock.extractVaultGitRepoArchive.mockResolvedValueOnce({ ok: true, path: '/Users/example/backups/notes.extract' })
    await api.extractVaultGitRepoArchive('/Users/example/vaults/Notes', '/Users/example/backups/notes.tgz')
    expect(mocks.PoutineVaultMock.extractVaultGitRepoArchive).toHaveBeenCalledWith({
      path: '/Users/example/backups/notes.tgz',
      root: '/Users/example/vaults/Notes',
    })

    mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract.mockResolvedValueOnce({ ok: true, backupPath: '/Users/example/backups/before.tgz' })
    await api.restoreVaultGitRepoArchiveExtract('/Users/example/vaults/Notes', '/Users/example/backups/notes.extract')
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).toHaveBeenCalledWith({
      path: '/Users/example/backups/notes.extract',
      root: '/Users/example/vaults/Notes',
    })
    expect(mocks.commitVault).toHaveBeenCalledWith({ reason: 'before git repo restore', root: '/Users/example/vaults/Notes' })

    await api.deleteVaultGitRepoItem('/Users/example/vaults/Notes', '/Users/example/backups/notes.tgz')
    expect(mocks.PoutineVaultMock.deleteVaultGitRepoItem).toHaveBeenCalledWith({
      path: '/Users/example/backups/notes.tgz',
      root: '/Users/example/vaults/Notes',
    })

    expect(mocks.PoutineVaultMock.backupVaultGitRepo).not.toHaveBeenCalledWith({ root: '/Users/example/vaults/Primary' })
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).not.toHaveBeenCalledWith(expect.objectContaining({ root: '/Users/example/vaults/Primary' }))
  })

  it('a window whose root is not mounted does not restore the primary', async () => {
    const api = new CapacitorPlatformApi()
    mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract.mockResolvedValueOnce({ ok: true, backupPath: '/Users/example/backups/before.tgz' })

    await api.restoreVaultGitRepoArchiveExtract('/Users/example/vaults/Retired', '/Users/example/backups/retired.extract')

    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).toHaveBeenCalledWith({
      path: '/Users/example/backups/retired.extract',
      root: '/Users/example/vaults/Retired',
    })
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).not.toHaveBeenCalledWith(expect.objectContaining({ root: '/Users/example/vaults/Primary' }))
    expect(mocks.commitVault).not.toHaveBeenCalledWith(expect.objectContaining({ root: '/Users/example/vaults/Primary' }))
    expect(mocks.commitVault).toHaveBeenCalledWith({ reason: 'before git repo restore', root: '/Users/example/vaults/Retired' })
  })

  it('does not start destructive mobile restores when the pre-restore git commit fails', async () => {
    const api = makeApi()
    const restoreCallsBefore = mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract.mock.calls.length
    const freshRestoreCallsBefore = mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtractFresh.mock.calls.length
    mocks.commitVault.mockRejectedValueOnce(new Error('unable to preserve local changes'))

    await expect(api.restoreVaultGitRepoArchiveExtract('/mobile/Sources/PoutineVault', '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked')).rejects.toThrow('unable to preserve local changes')
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtract).toHaveBeenCalledTimes(restoreCallsBefore)

    mocks.commitVault.mockRejectedValueOnce(new Error('unable to preserve local changes before fresh restore'))
    await expect(api.restoreVaultGitRepoArchiveExtractFresh('/mobile/Sources/PoutineVault', '/mobile/Sources/PoutineVault-git-repo-260602-123456.unpacked')).rejects.toThrow('unable to preserve local changes before fresh restore')
    expect(mocks.PoutineVaultMock.restoreVaultGitRepoArchiveExtractFresh).toHaveBeenCalledTimes(freshRestoreCallsBefore)
  })

  it('rejects a native backup, unpack or folder reset failure and keeps a cancel as cancelled (R14)', async () => {
    const api = makeApi()
    mocks.PoutineVaultMock.backupVaultGitRepo.mockResolvedValueOnce({ ok: false, reason: 'No space left on device' })
    await expect(api.backupVaultGitRepo('/mobile/Sources/PoutineVault')).rejects.toThrow('No space left on device')
    mocks.PoutineVaultMock.backupVaultGitRepo.mockResolvedValueOnce({ ok: false, reason: 'cancelled' })
    await expect(api.backupVaultGitRepo('/mobile/Sources/PoutineVault')).resolves.toEqual({ ok: false, reason: 'cancelled' })
    mocks.PoutineVaultMock.extractVaultGitRepoArchive.mockResolvedValueOnce({ ok: false, reason: 'Wrong password or damaged backup' })
    await expect(api.extractVaultGitRepoArchive('/mobile/Sources/PoutineVault', '/mobile/Sources/a.tgz')).rejects.toThrow('Wrong password or damaged backup')
    // A failed reset once came back as `{ ok: false, path, type }`, which Settings showed as the new location.
    mocks.PoutineVaultMock.clearCustomBackupFolder.mockResolvedValueOnce({ ok: false, path: '', type: 'local' })
    await expect(api.clearCustomBackupFolder()).rejects.toThrow('Unable to reset the backup location.')
  })

  it('rejects sharing mobile git repo archive paths outside the backup list', async () => {
    mocks.PoutineVaultMock.listVaultGitRepoArchives.mockResolvedValueOnce({
      ok: true,
      archives: [{ name: 'PoutineVault-git-repo-260602-123456.tgz', path: '/mobile/Sources/My Backups/PoutineVault-git-repo-260602-123456.tgz', updatedAt: '', size: 100 }],
      extracts: [],
    })
    const api = makeApi()

    await expect(api.openVaultGitRepoArchive('/mobile/Sources/PoutineVault', '/mobile/Sources/Other/PoutineVault-git-repo-260602-123456.tgz')).rejects.toThrow('Selected item is not a valid git repo archive in the backup directory.')

    expect(mocks.PoutineShareMock.share).not.toHaveBeenCalled()
  })

  it('uses an explicit initial path when choosing a mobile vault directory', async () => {
    mocks.PoutineVaultMock.chooseVault.mockResolvedValueOnce({ path: null })
    const api = makeApi()

    await expect(api.chooseVault({ initialPath: '/mobile/Sources/CurrentVault' })).resolves.toBeNull()

    expect(mocks.PoutineVaultMock.chooseVault).toHaveBeenCalledWith({ initialPath: '/mobile/Sources/CurrentVault' })
  })

  it('forwards native device info for Bluetooth identity naming', async () => {
    mocks.PoutineVaultMock.getDeviceInfo.mockResolvedValueOnce({
      kind: 'ipad',
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      name: "Alex's iPad",
      modelName: 'iPad',
      systemName: 'iPadOS',
      systemVersion: '18.5',
      displayName: "Alex's iPad (iPadOS 18.5)",
    })
    const api = makeApi()

    await expect(api.getBluetoothDeviceInfo()).resolves.toEqual(expect.objectContaining({
      kind: 'ipad',
      deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
      displayName: "Alex's iPad (iPadOS 18.5)",
    }))
  })

  it('resets persisted mobile tab groups to the kept Settings tab and view sizing without changing the vault', async () => {
    mocks.PoutineVaultMock.readFile.mockResolvedValueOnce({
      content: JSON.stringify(mobileSettingsForVaultPath('/vault', {
        layoutDensity: 'comfy',
        fontScalePercent: 25,
        windows: {
          [sceneWindowId]: {
            id: sceneWindowId,
            vaultId: 'vault_1',
            sidebarWidth: 333,
            groups: [{
              id: 'group_1',
              width: 100,
              activeTabId: 'utility:settings',
              tabs: [{ id: 'task:one', type: 'task', objectId: 'task_one' }, { id: 'utility:settings', type: 'utility', objectId: 'settings' }],
            }],
          },
        },
      }, sceneWindowId)),
    })
    const api = makeApi()
    const layout: ResetViewStateRequest['layout'] = {
      activeWorkspaceTabId: 'utility:settings',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [{ id: 'utility:settings', vaultId: 'vault_1', type: 'utility', utility: 'settings' }],
      workspaceGroupShares: [],
    }

    await api.resetViewState({ layoutDensity: 'comfy', fontScalePercent: 0, workspaceSplitPercent: 50, layout })

    expect(mocks.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'settings/app-settings.json' }))
    expect(mocks.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'settings/session-state.json' }))
    const settingsWrite = mocks.writeFile.mock.calls.find(([arg]) => arg.path === 'settings/app-settings.json')?.[0]
    const sessionWrite = mocks.writeFile.mock.calls.find(([arg]) => arg.path === 'settings/session-state.json')?.[0]
    const saved = JSON.parse(settingsWrite.content)
    const savedSession = JSON.parse(sessionWrite.content)
    expect(saved.vaultPath).toBeUndefined()
    expect(saved.layoutDensity).toBe('comfy')
    expect(saved.fontScalePercent).toBe(0)
    expect(saved.windows).toBeUndefined()
    expect(saved.lastFocusedWindowId).toBeUndefined()
    expect(savedSession.windows[sceneWindowId].groups).toEqual(savedGroupsFromTabLayout(layout))
    expect(savedSession.windows[sceneWindowId].groups[0].tabs).toEqual([expect.objectContaining({ id: 'utility:settings' })])
    expect(savedSession.windows[sceneWindowId]).not.toHaveProperty('sidebarWidth')
    expect(savedSession.lastFocusedWindowId).toBe(sceneWindowId)
    expect(saved).not.toHaveProperty('windowScene')
  })

  it('does not rewrite app settings when the normalized mobile settings are unchanged', async () => {
    const persisted = mobileSettingsForVaultPath('/vault', {
      theme: 'system',
      layoutDensity: 'dense',
      fontScalePercent: 0,
      selectedModel: { provider: 'openai', model: 'gpt-4.1' },
      transcriptBackend: 'whisper-cpp',
      transcriptLanguage: 'en',
      notificationsEnabled: true,
    }, sceneWindowId)
    const { vaultPath: _vaultPath, ...persistedContent } = persisted
    mocks.PoutineVaultMock.readFile.mockResolvedValue({
      content: JSON.stringify(persistedContent),
    })
    const api = makeApi()

    await api.writeAppSettings({
      theme: 'system',
      layoutDensity: 'dense',
      fontScalePercent: 0,
      selectedModel: { provider: 'openai', model: 'gpt-4.1' },
      transcriptBackend: 'whisper-cpp',
      transcriptLanguage: 'en',
      notificationsEnabled: true,
      vaultPath: '/vault',
    })

    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  // APP-5 (iPad windows): every window shares settings/app-settings.json and session-state.json.
  // Found on an iPad simulator with two windows: each window stamped its own scene id (and the
  // focused window) into them on every save, and a layout's in-memory `undefined` fields never
  // compared equal to the file, so the windows rewrote both files back and forth.
  it('two windows saving the same settings and layouts settle: no window rewrites what the other wrote', async () => {
    const files = new Map<string, string>()
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      const content = files.get(path)
      if (content === undefined) throw nativeMissingFile('missing')
      return { content }
    })
    mocks.writeFile.mockImplementation(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content)
      return { ok: true }
    })
    const windowApi = (windowId: string) => {
      const api = makeApi()
      // @ts-expect-error private field access for test setup
      api._windowIdentity = { windowId, sceneId: `scene.${windowId}`, platform: 'ios' }
      return api
    }
    const primary = windowApi('ios_scene_primary')
    const secondary = windowApi('ios_scene_secondary')
    const layout = (panel: string) => ({ activeWorkspaceTabId: panel, activeRightWorkspaceTabIds: [], rightWorkspaceTabGroups: [], workspacePanels: [{ id: panel, vaultId: 'vault_test', type: 'list' as const, section: 'tasks' as const }] })
    const hasFocus = vi.spyOn(document, 'hasFocus')
    // The primary window is focused; the secondary one saves in the background.
    const round = async () => {
      hasFocus.mockReturnValue(true)
      await primary.writeAppSettings({ theme: 'system', vaultPath: '/vault' })
      await primary.saveWindowTabLayout({ sessionId: 'ios_scene_primary', vaultId: 'vault_test', layout: layout('list:tasks') })
      hasFocus.mockReturnValue(false)
      await secondary.writeAppSettings({ theme: 'system', vaultPath: '/vault' })
      await secondary.saveWindowTabLayout({ sessionId: 'ios_scene_secondary', vaultId: 'vault_test', layout: layout('list:notes') })
    }
    await round()
    const settled = mocks.writeFile.mock.calls.length
    await round()
    await round()
    expect(mocks.writeFile).toHaveBeenCalledTimes(settled)
    expect(JSON.parse(files.get('settings/app-settings.json') ?? '{}')).not.toHaveProperty('windowId')
    expect(JSON.parse(files.get('settings/session-state.json') ?? '{}')).toMatchObject({ lastFocusedWindowId: 'ios_scene_primary' })
    hasFocus.mockRestore()
  })

  // Found on an iPhone simulator: an install over the app (an app update does the same) moves the
  // app's data container, so the vault's absolute path changes while its files stay. The vault was
  // registered under an id derived from that path, a new id after every move, while settings.yaml
  // kept its own: a tab saved under the old id named no vault any more.
  it('registers the vault under its stamped id, so a moved app container keeps the vault id, the tabs and the current user', async () => {
    const files = new Map<string, string>([['settings/settings.yaml', `format: ${vaultSettingsFormat}\nvaultId: vault_stamped\n`]])
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      const content = files.get(path)
      if (content === undefined) throw nativeMissingFile('missing')
      return { content }
    })
    mocks.writeFile.mockImplementation(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content)
      return { ok: true }
    })
    // Each launch is a fresh module: the bootstrap (the vault's path) is memoized once per page load.
    const launchFrom = async (repoPath: string) => {
      mocks.PoutineVaultMock.bootstrap.mockReset()
      mocks.PoutineVaultMock.bootstrap.mockResolvedValue({ status: 'ready', repoPath, gitBackendAvailable: true })
      vi.resetModules()
      const api = new (await import('./capacitorPlatformApi')).CapacitorPlatformApi()
      // @ts-expect-error private field access for test setup
      api._windowIdentity = { windowId: sceneWindowId, sceneId: 'scene.primary', platform: 'ios' }
      return { api, settings: await api.readAppSettings() }
    }
    const before = await launchFrom('/containers/OLD/Documents/PoutineVault')
    expect(before.settings.vaultId).toBe('vault_stamped')
    await before.api.writeAppSettingsEntries('currentUserByVault', { set: { vault_stamped: 'person_me' } })
    await before.api.saveWindowTabLayout({
      sessionId: sceneWindowId,
      vaultId: String(before.settings.vaultId),
      // A panel names the vault the window read it under.
      layout: { activeWorkspaceTabId: 'list:tasks', activeRightWorkspaceTabIds: [], rightWorkspaceTabGroups: [], workspacePanels: [{ id: 'list:tasks', vaultId: String(before.settings.vaultId), type: 'list', section: 'tasks' }] },
    })

    const after = await launchFrom('/containers/NEW/Documents/PoutineVault')
    const normalized = normalizeAppSettingsWithVaultIdentity(after.settings, { windowId: sceneWindowId })
    expect(after.settings.vaultId).toBe('vault_stamped')
    expect(normalized.vaults).toEqual({ vault_stamped: { id: 'vault_stamped', name: 'PoutineVault', path: '/containers/NEW/Documents/PoutineVault' } })
    const session = at(normalized.windows, sceneWindowId)
    expect(session.vaultId).toBe('vault_stamped')
    expect(tabLayoutFromSavedGroups(session.groups, session.vaultId)?.workspacePanels).toEqual([{ id: 'list:tasks', vaultId: 'vault_stamped', type: 'list', section: 'tasks' }])
    expect((after.settings as Record<string, unknown>).currentUserByVault).toEqual({ vault_stamped: 'person_me' })
  })

  it('rejects volatile window session keys in generic mobile app-settings writes', async () => {
    const api = makeApi()

    await expect(api.writeAppSettings({
      windows: { [sceneWindowId]: { id: sceneWindowId, vaultId: 'vault_1', groups: [] } },
    })).rejects.toThrow(/Volatile window session keys/)
  })

  it('saves mobile tab layout through the dedicated window session API', async () => {
    mocks.PoutineVaultMock.readFile.mockResolvedValue({
      content: JSON.stringify(mobileSettingsForVaultPath('/vault', {}, sceneWindowId)),
    })
    const api = makeApi()

    await expect(api.saveWindowTabLayout({
      sessionId: sceneWindowId,
      vaultId: 'vault_1',
      layout: {
        activeWorkspaceTabId: 'tasks_list',
        activeRightWorkspaceTabIds: [],
        rightWorkspaceTabGroups: [],
        workspacePanels: [{ id: 'tasks_list', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
      },
    })).resolves.toEqual({ ok: true })

    const sessionWrite = mocks.writeFile.mock.calls.find(([arg]) => arg.path === 'settings/session-state.json')?.[0]
    const savedSession = JSON.parse(sessionWrite.content)
    expect(savedSession.windows[sceneWindowId].groups).toEqual([expect.objectContaining({
      activeTabId: 'tasks_list',
      tabs: [expect.objectContaining({ id: 'tasks_list', type: 'tasks-list' })],
    })])
    expect(JSON.parse(sessionWrite.content).windows[sceneWindowId]).not.toHaveProperty('sidebarWidth')
  })

  it('does not migrate window state out of app-settings.json into session state (PROD-2: app-local state)', async () => {
    const legacy = mobileSettingsForVaultPath('/vault', {
      theme: 'system',
      windows: {
        [sceneWindowId]: {
          id: sceneWindowId,
          vaultId: 'vault_1',
          sidebarWidth: 333,
          groups: [{
            id: 'group_1',
            width: 100,
            activeTabId: 'utility:settings',
            tabs: [{ id: 'utility:settings', type: 'utility', objectId: 'settings' }],
          }],
        },
      },
    }, sceneWindowId)
    const { vaultPath: _vaultPath, ...legacyContent } = legacy
    mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
      if (path === 'settings/session-state.json') throw new Error('missing session state')
      if (path === 'settings/app-settings.json') return { content: JSON.stringify(legacyContent) }
      throw new Error(`Unexpected path: ${path}`)
    })
    const api = makeApi()

    await api.writeAppSettings({ theme: 'dark' })

    const appSettingsWrite = mocks.writeFile.mock.calls.find(([arg]) => arg.path === 'settings/app-settings.json')?.[0]
    const sessionWrite = mocks.writeFile.mock.calls.find(([arg]) => arg.path === 'settings/session-state.json')?.[0]
    expect(JSON.parse(appSettingsWrite.content)).not.toHaveProperty('windows')
    expect(JSON.parse(appSettingsWrite.content).theme).toBe('dark')
    // Whatever session state is written is the fresh default, not the old window layout.
    expect(sessionWrite?.content ?? '').not.toContain('utility:settings')
  })

  it('queues a git commit after deleteFile completes', async () => {
    const api = makeApi()

    await api.deleteFile('/vault/task/task_abc.toml')
    await flushCommitQueue()

    expect(mocks.commitVault).toHaveBeenCalledOnce()
  })

  it('forwards native speech audio level events and removes the listener on cleanup', async () => {
    const remove = vi.fn()
    let listener: ((data: { level: number; averagePower?: number; peakPower?: number }) => void) | undefined
    mocks.PoutineSpeechMock.addListener.mockImplementationOnce(async (eventName, callback) => {
      expect(eventName).toBe('audioLevel')
      listener = callback as typeof listener
      return { remove }
    })
    const api = makeApi()
    const callback = vi.fn()

    const cleanup = api.onSpeechAudioLevel(callback)
    listener?.({ level: 0.72, averagePower: -18, peakPower: -9 })

    expect(callback).toHaveBeenCalledWith({ level: 0.72, averagePower: -18, peakPower: -9 })

    cleanup()
    await Promise.resolve()
    listener?.({ level: 0.2 })

    expect(remove).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['transcriptionResult', 'onSpeechRecognitionResult', { text: 'hello', isFinal: true, confidence: 0.9 }],
    ['transcriptionError', 'onSpeechRecognitionError', { message: 'no mic', fatal: true, code: 'denied' }],
    ['recordingState', 'onSpeechRecordingState', { state: 'recording', message: 'started' }],
  ] as const)('forwards the native speech %s event through %s and removes the listener on cleanup', async (eventName, method, payload) => {
    const remove = vi.fn()
    let listener: ((data: unknown) => void) | undefined
    mocks.PoutineSpeechMock.addListener.mockImplementationOnce(async (name, callback) => {
      expect(name).toBe(eventName)
      listener = callback as typeof listener
      return { remove }
    })
    const api = makeApi()
    const callback = vi.fn()

    const cleanup = (api[method] as (cb: (data: unknown) => void) => () => void)(callback)
    listener?.(payload)
    expect(callback).toHaveBeenCalledWith(payload)

    cleanup()
    await Promise.resolve()
    listener?.({ ...payload, text: 'late' })

    expect(remove).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('uses a concrete English locale for on-device Apple Speech streaming', async () => {
    const api = makeApi()

    await api.startSpeechRecognition({ language: 'en', requireOnDevice: true })

    expect(mocks.PoutineSpeechMock.startStreaming).toHaveBeenCalledWith({
      language: 'en-US',
      requireOnDevice: true,
    })
  })

  it('exposes the SpeechAnalyzer engine availability, consented asset install with progress, and retry (E2)', async () => {
    const remove = vi.fn()
    let progressListener: ((data: { phase: string; fraction: number }) => void) | undefined
    mocks.PoutineSpeechMock.addListener.mockImplementationOnce(async (eventName, callback) => {
      expect(eventName).toBe('engineProgress')
      progressListener = callback as typeof progressListener
      return { remove }
    })
    mocks.PoutineSpeechMock.prepareEngine.mockImplementationOnce(async () => {
      progressListener?.({ phase: 'download', fraction: 0.25 })
      progressListener?.({ phase: 'download', fraction: -1 })
      return { ok: true }
    })
    const api = makeApi()

    await expect(api.speechEngineAvailability({ language: 'en' })).resolves.toEqual({ engine: 'apple-speechanalyzer', state: 'ready', languages: ['en-US'], managedBySystem: true })
    mocks.PoutineSpeechMock.getEngineAvailability.mockResolvedValueOnce({
      engine: 'apple-speechanalyzer',
      state: 'needsDownload',
      languages: ['en-US'],
      managedBySystem: true,
      reasonCode: 'assets-needed',
    })
    await expect(api.speechEngineAvailability()).resolves.toMatchObject({
      state: 'needsDownload',
      reasonCode: 'assets-needed',
    })
    mocks.PoutineSpeechMock.getEngineAvailability.mockResolvedValueOnce({ engine: 'apple-speechanalyzer', state: 'unsupported', languages: [], managedBySystem: true, reason: 'Unsupported locale.' })
    await expect(api.speechEngineAvailability()).rejects.toMatchObject({ code: 'unknown-speech-reason' })
    expect(mocks.PoutineSpeechMock.getEngineAvailability).toHaveBeenCalledWith({ language: 'en-US' })

    const progress = vi.fn()
    await api.prepareSpeechEngine({ language: 'en', consentToSystemDownload: true }, progress)
    expect(mocks.PoutineSpeechMock.prepareEngine).toHaveBeenCalledWith({ language: 'en-US', consentToSystemDownload: true })
    expect(progress.mock.calls).toEqual([[{ phase: 'download', fraction: 0.25 }], [{ phase: 'download', fraction: null }]])
    await Promise.resolve()
    expect(remove).toHaveBeenCalledOnce()

    // Two failures: each retry names its own clip (never "the newest").
    await expect(api.failedTranscriptions('transcript_1')).resolves.toEqual([{ retryId: 'retry-1', createdAt: '2026-11-09T10:00:00Z' }, { retryId: 'retry-2', createdAt: '2026-11-09T10:05:00Z' }])
    expect(mocks.PoutineSpeechMock.failedRecordedTranscriptions).toHaveBeenCalledWith({ retryOwnerId: 'transcript_1' })
    await expect(api.retryTranscription('retry-1')).resolves.toEqual({ text: 'retried', accepted: true })
    await api.retryTranscription('retry-2')
    // The plugin's reason is the code; its old sentence is no longer read as the code.
    mocks.PoutineSpeechMock.retryRecordedTranscription.mockResolvedValueOnce({ text: '', accepted: false, reason: 'no-speech' }).mockResolvedValueOnce({ text: '', accepted: false, reason: 'No speech recognized.' })
    await expect(api.retryTranscription('retry-4')).resolves.toEqual({ text: '', accepted: false, reason: 'no-speech' })
    await expect(api.retryTranscription('retry-5')).resolves.toEqual({ text: '', accepted: false })
    expect(mocks.PoutineSpeechMock.retryRecordedTranscription.mock.calls).toEqual([[{ retryId: 'retry-1' }], [{ retryId: 'retry-2' }], [{ retryId: 'retry-4' }], [{ retryId: 'retry-5' }]])
    // The retry leaves the clip; only the discard (after the text is placed) deletes it.
    expect(mocks.PoutineSpeechMock.discardRecordedTranscription).not.toHaveBeenCalled()
    await api.discardFailedTranscription('retry-1')
    expect(mocks.PoutineSpeechMock.discardRecordedTranscription).toHaveBeenCalledWith({ retryId: 'retry-1' })
    await api.startSpeechRecognition({ language: 'en', recordingId: 'rec_1', ownerId: 'transcript_1', retryId: 'rec_1', retryOwnerId: 'transcript_1' })
    expect(mocks.PoutineSpeechMock.startStreaming).toHaveBeenLastCalledWith({ language: 'en-US', recordingId: 'rec_1', ownerId: 'transcript_1', retryId: 'rec_1', retryOwnerId: 'transcript_1' })
    await api.stopAudioTranscriptionRecording({ language: 'en', retryId: 'retry-3', retryOwnerId: 'transcript_1' })
    expect(mocks.PoutineSpeechMock.stopRecordingAndTranscribe).toHaveBeenCalledWith({ language: 'en-US', retryId: 'retry-3', retryOwnerId: 'transcript_1' })
  })

  it('names the missing permission (with a code for "Open Settings") when recording is not allowed (E2)', async () => {
    mocks.PoutineSpeechMock.getPermissionState.mockResolvedValueOnce({ speech: 'authorized', microphone: 'denied', canRecord: false, speechRequired: false })
    mocks.PoutineSpeechMock.requestPermission.mockResolvedValueOnce({ granted: false, speechStatus: 'authorized', missing: 'microphone' })
    const api = makeApi()
    await expect(api.startSpeechRecognition({ language: 'en' })).rejects.toMatchObject({
      message: 'Microphone access is off for Poutine. Turn on Microphone for Poutine in Settings to record.',
      code: 'permission-microphone',
    })
    expect(mocks.PoutineSpeechMock.startStreaming).not.toHaveBeenCalled()

    mocks.PoutineSpeechMock.getPermissionState.mockResolvedValueOnce({ speech: 'denied', microphone: 'granted', canRecord: false, speechRequired: true })
    mocks.PoutineSpeechMock.requestPermission.mockResolvedValueOnce({ granted: false, speechStatus: 'denied', missing: 'speech' })
    await expect(api.startAudioTranscriptionRecording({})).rejects.toMatchObject({ code: 'permission-speech' })

    await api.openPermissionSettings('camera')
    expect(mocks.PoutineSecurityMock.openSettings).toHaveBeenCalledOnce()
  })

  it('forwards native sync conflict inbox events and actions', async () => {
    const listeners = new Map<string, (data: Record<string, unknown>) => void>()
    mocks.PoutineSyncMock.addListener.mockImplementation(async (eventName: string, callback: (data: Record<string, unknown>) => void) => {
      listeners.set(eventName, callback)
      return { remove: vi.fn() }
    })
    mocks.PoutineSyncMock.listConflicts.mockResolvedValueOnce({
      conflicts: [{
        id: 'ipad_alex:task/shared.toml',
        objectPath: 'task/shared.toml',
        objectType: 'tasks',
        device: "Alex's iPad",
        autoMergedFields: [],
        pendingFields: ['title'],
        lifecycle: 'temporary',
        detectedAt: '2026-06-01T12:00:00.000Z',
      }],
    })
    const api = makeApi()
    const callback = vi.fn()
    const onVaultChanged = vi.fn()
    api.onVaultChanged(onVaultChanged)

    await expect(api.listSyncConflicts({ root: '/vault' })).resolves.toEqual({
      conflicts: [expect.objectContaining({ id: 'ipad_alex:task/shared.toml' })],
    })
    await expect(api.resolveSyncConflict({ root: '/vault', id: 'ipad_alex:task/shared.toml', decision: 'keepRemote' })).resolves.toEqual({ ok: true })
    // A vault mounted beside the primary: the call names it, and its change is reported for it.
    await expect(api.resolveSyncConflict({ root: '/work/', id: 'ipad_alex:note/shared.md', decision: 'applyManualMerge' })).resolves.toEqual({ ok: true })
    await expect(api.promoteSyncConflictCopy({ root: '/work', id: 'ipad_alex:project/shared.toml' })).resolves.toEqual({ ok: true })
    await expect(api.discardSyncConflictCopy({ root: '/work', id: 'ipad_alex:task/shared.toml' })).resolves.toEqual({ ok: true })

    api.onSyncConflictEvent(callback)
    await Promise.resolve()
    listeners.get('syncConflictResolved')?.({ id: 'ipad_alex:task/shared.toml', decision: 'discard', objectPath: 'task/shared.toml', root: '/work' })

    expect(mocks.PoutineSyncMock.listConflicts).toHaveBeenCalledWith({ root: '/vault' })
    expect(mocks.PoutineSyncMock.resolveConflict).toHaveBeenCalledWith({ root: '/vault', id: 'ipad_alex:task/shared.toml', decision: 'keepRemote' })
    expect(mocks.PoutineSyncMock.resolveConflict).toHaveBeenCalledWith({ root: '/work', id: 'ipad_alex:note/shared.md', decision: 'applyManualMerge' })
    expect(mocks.PoutineSyncMock.promoteCopy).toHaveBeenCalledWith({ root: '/work', id: 'ipad_alex:project/shared.toml' })
    expect(mocks.PoutineSyncMock.discardCopy).toHaveBeenCalledWith({ root: '/work', id: 'ipad_alex:task/shared.toml' })
    expect(callback).toHaveBeenCalledWith({ id: 'ipad_alex:task/shared.toml', decision: 'discard', objectPath: 'task/shared.toml', root: '/work' })
    expect(onVaultChanged).toHaveBeenCalledTimes(3)
    expect(onVaultChanged).toHaveBeenNthCalledWith(1, '/vault', {
      root: '/vault',
      relativePath: 'task/shared.toml',
      event: 'change',
      source: 'conflict-resolution',
    })
    expect(onVaultChanged).toHaveBeenNthCalledWith(2, '/work', {
      root: '/work',
      relativePath: 'note/shared.md',
      event: 'change',
      source: 'conflict-resolution',
    })
    expect(onVaultChanged).toHaveBeenNthCalledWith(3, '/work', {
      root: '/work',
      relativePath: 'project/shared.toml',
      event: 'change',
      source: 'conflict-resolution',
    })
  })

  it('clears the local Bluetooth trust store without notifying peers', async () => {
    mocks.PoutineSecurityMock.listPairedDevices.mockResolvedValueOnce({
      devices: [
        { deviceId: 'iphone_alex', deviceName: "Alex's iPhone", publicKey: 'self-public-key', keyAgreementPublicKey: 'self-sync-key', keyId: 'self', isRevoked: false },
        { deviceId: 'ipad_alex', deviceName: "Alex's iPad", publicKey: 'ipad-public-key', keyAgreementPublicKey: 'ipad-sync-key', keyId: 'session_1', isRevoked: false },
        { deviceId: 'old_phone', deviceName: 'Old Phone', publicKey: 'old-public-key', keyAgreementPublicKey: 'old-sync-key', keyId: 'session_2', isRevoked: true },
      ],
    })
    const api = makeApi()

    await expect(api.clearBluetoothPairedDevices()).resolves.toEqual({ ok: true, count: 1 })

    expect(mocks.PoutineSecurityMock.clearPairedDevices).toHaveBeenCalledOnce()
    expect(mocks.PoutineSecurityMock.revokeDevice).not.toHaveBeenCalled()
    expect(mocks.PoutineBluetoothMock.notifyUnpair).not.toHaveBeenCalled()
  })

  it('treats a missing Bluetooth trust store as no paired devices', async () => {
    mocks.PoutineSecurityMock.listPairedDevices.mockRejectedValueOnce(Object.assign(new Error("The data couldn't be read because it is missing."), { code: 'trust-store-missing' }))
    const api = makeApi()

    await expect(api.listBluetoothPairedDevices()).resolves.toEqual([])
    expect(mocks.PoutineSecurityMock.revokeDevice).not.toHaveBeenCalled()
  })

  it('reads the trust-store code, not the message: an uncoded Keychain failure still rejects (W2-TS)', async () => {
    mocks.PoutineSecurityMock.listPairedDevices.mockRejectedValueOnce(Object.assign(new Error('Keychain item not found'), { code: 'failed' }))
    await expect(makeApi().listBluetoothPairedDevices()).rejects.toThrow('Keychain item not found')
  })

  it('treats clearing a missing Bluetooth trust store as a no-op', async () => {
    mocks.PoutineSecurityMock.listPairedDevices.mockRejectedValueOnce(Object.assign(new Error('Keychain item not found'), { code: 'trust-store-missing' }))
    const api = makeApi()

    await expect(api.clearBluetoothPairedDevices()).resolves.toEqual({ ok: true, count: 0 })
    expect(mocks.PoutineSecurityMock.clearPairedDevices).not.toHaveBeenCalled()
    expect(mocks.PoutineSecurityMock.revokeDevice).not.toHaveBeenCalled()
  })

  it('still surfaces real Bluetooth trust store read failures', async () => {
    mocks.PoutineSecurityMock.listPairedDevices.mockRejectedValueOnce(new Error('Keychain is locked'))
    const api = makeApi()

    await expect(api.listBluetoothPairedDevices()).rejects.toThrow('Keychain is locked')
  })

  it('does not propagate commitVault rejection and rejects the flush with it (R14)', async () => {
    mocks.commitVault.mockRejectedValueOnce(new Error('git backend unavailable'))
    const api = makeApi()

    await api.writeFile('/vault/task/task_abc.toml', 'content')
    await flushCommitQueue()

    await expect(api.flushVaultGitCommits('/vault')).rejects.toThrow('git backend unavailable')
  })

  it('flushes pending mobile commits before reading object history and sends a relative git path', async () => {
    mocks.PoutineGitMock.fileHistory.mockResolvedValueOnce({ entries: [], hasMore: false })
    const api = makeApi()

    await api.writeFile('/vault/task/task_abc.toml', 'content')
    await api.objectGitHistory('/vault', '/vault/task/task_abc.toml')

    expect(mocks.commitVault.mock.invocationCallOrder[0]).toBeLessThan(at(mocks.PoutineGitMock.fileHistory.mock.invocationCallOrder, 0))
    expect(mocks.PoutineGitMock.fileHistory).toHaveBeenCalledWith({
      path: 'task/task_abc.toml',
      root: '/vault',
      maxCount: 101,
    })
  })

  it("reads, retries and follows a vault's native commit health (SD3) in the web layer's shape", async () => {
    mocks.PoutineGitMock.vaultCommitHealth.mockResolvedValueOnce({ state: 'retrying', attempt: 2, nextAt: 4000, reason: 'index.lock' })
    mocks.PoutineGitMock.retryVaultCommits.mockResolvedValueOnce({ state: 'ok' })
    const native = nextGitListener()
    const api = makeApi()

    await expect(api.vaultCommitHealth('/vault')).resolves.toEqual({ state: 'retrying', attempt: 2, nextAt: 4000, reason: 'index.lock' })
    expect(mocks.PoutineGitMock.vaultCommitHealth).toHaveBeenCalledWith({ root: '/vault' })
    await expect(api.retryVaultCommits('/vault')).resolves.toEqual({ state: 'ok' })
    const events: unknown[] = []
    api.onNotice((event) => events.push(event))
    await Promise.resolve()
    native.send?.({ root: '/vault', health: { state: 'failed', reason: 'disk full' } })
    expect(events).toEqual([{ key: 'vault-commits:/vault', op: 'raise', code: 'vault-commit-failed', subject: { root: '/vault' }, cause: 'disk full' }])
  })

  it("names a vault's native commit health by this window's one spelling of it, and only for vaults open here", async () => {
    const native = nextGitListener()
    const api = makeApi()
    await api.watchVault('/vaults/Home')
    const events: unknown[] = []
    api.onNotice((event) => events.push((event as { subject: { root: string } }).subject.root, (event as { op: string }).op))
    await Promise.resolve()
    // Native names the queue's resolved root (`/private/var/…` for `/var/…`): the window's spelling wins.
    native.send?.({ root: '/private/vault', health: { state: 'failed', reason: 'disk full' } })
    native.send?.({ root: '/private/vaults/Home/', health: { state: 'failed', reason: 'disk full' } })
    native.send?.({ root: '/vaults/Home', health: { state: 'ok' } })
    // A vault this window has not opened has no spelling here: it reads its health when it opens it.
    native.send?.({ root: '/private/vaults/Other', health: { state: 'failed', reason: 'disk full' } })
    native.send?.({ root: '/vaults/Home/inner', health: { state: 'failed', reason: 'disk full' } })
    expect(events).toEqual(['/vault', 'raise', '/vaults/Home', 'raise', '/vaults/Home', 'resolve'])
  })

  it("names the read errors a native index batch adds or clears by this window's spelling of the vault, and only for vaults open here (SE4)", async () => {
    let send: ((data: unknown) => void) | undefined
    mocks.PoutineVaultMock.addListener.mockImplementationOnce(async (_eventName: string, listener: (data: unknown) => void) => {
      send = listener
      return { remove: vi.fn() }
    })
    const api = makeApi()
    await api.watchVault('/vaults/Home')
    const events: unknown[] = []
    api.onNotice((event) => events.push(event))
    await Promise.resolve()
    send?.({ root: '/private/vaults/Home', readPaths: ['task/a.toml'], errors: [{ path: 'task/a.toml', message: 'unreadable' }] })
    send?.({ root: '/private/vaults/Home', errors: [] })
    send?.({ root: '/private/vaults/Other', errors: [{ path: 'x', message: 'm' }] })
    expect(events).toEqual([
      { key: 'vault-read:/vaults/Home:task/a.toml', op: 'raise', code: 'vault-read-failed', subject: { root: '/vaults/Home', path: 'task/a.toml' }, cause: 'unreadable' },
      // A batch that read every file sweeps every read-error notice of the vault, whoever raised it.
      { key: 'vault-read:/vaults/Home:', op: 'resolve', code: 'vault-read-failed', subject: { root: '/vaults/Home' } },
    ])
  })

  it("previews an attachment's file in QuickLook for Open externally", async () => {
    const api = makeApi()
    await expect(api.openVaultFileExternally('/vault/', 'attachment/My Report.pdf')).resolves.toEqual({ ok: true })
    expect(mocks.PoutineShareMock.previewFile).toHaveBeenCalledWith({ path: '/vault/attachment/My Report.pdf' })
    expect(mocks.PoutineShareMock.shareFile).not.toHaveBeenCalled()
    mocks.PoutineShareMock.canPreviewFile.mockResolvedValueOnce({ previewable: false })
    mocks.PoutineShareMock.previewFile.mockClear()
    await expect(api.openVaultFileExternally('/vault', 'attachment/data.bin')).resolves.toEqual({ ok: true })
    expect(mocks.PoutineShareMock.shareFile).toHaveBeenCalledWith({ path: '/vault/attachment/data.bin' })
    expect(mocks.PoutineShareMock.previewFile).not.toHaveBeenCalled()
    mocks.PoutineShareMock.previewFile.mockRejectedValueOnce(new Error('not readable'))
    await expect(api.openVaultFileExternally('/vault', 'attachment/x.pdf')).rejects.toThrow('not readable')
  })

  it("shows the cloud-deletion questions already waiting, then each new one, under this window's spelling of its vault, and answers them (SD2)", async () => {
    const asked = (id: string, root: string) => ({ id, root, paths: ['task/task_a.toml'], message: 'm', detail: 'd', keepLabel: 'Keep in History', saveLabel: 'Save as Deleted' })
    mocks.PoutineGitMock.pendingCloudDeletionQuestions.mockResolvedValueOnce({ questions: [asked('waiting', '/private/vault')] })
    mocks.PoutineGitMock.answerCloudDeletionQuestion.mockResolvedValueOnce({ ok: true })
    const native = nextGitListener()
    const api = makeApi()
    const ids: string[] = []
    api.onCloudDeletionQuestion((question) => ids.push(`${question.id}@${question.root}`))
    await flushCommitQueue()
    native.send?.(asked('new', '/vault'))
    // A vault this window has not opened is another window's question.
    native.send?.(asked('elsewhere', '/vaults/Other'))
    expect(ids).toEqual(['waiting@/vault', 'new@/vault'])
    await expect(api.answerCloudDeletionQuestion('new', true)).resolves.toEqual({ ok: true })
    expect(mocks.PoutineGitMock.answerCloudDeletionQuestion).toHaveBeenCalledWith({ id: 'new', save: true })
    // L876: a closed notice answers nothing, so the native question can be asked again.
    mocks.PoutineGitMock.dismissCloudDeletionQuestion.mockResolvedValueOnce({ ok: true })
    await expect(api.dismissCloudDeletionQuestion('new')).resolves.toEqual({ ok: true })
    expect(mocks.PoutineGitMock.dismissCloudDeletionQuestion).toHaveBeenCalledWith({ id: 'new' })
  })

  it('forwards mobile vault history paging requests and returns native page metadata', async () => {
    mocks.PoutineGitMock.vaultHistory.mockResolvedValueOnce({
      entries: [{ revision: 'r2', shortRevision: 'r2', committedAt: '', author: '', subject: '', changedFiles: [] }],
      hasMore: true,
      nextCursor: 'r2',
    })
    const api = makeApi()

    await expect(api.gitHistory('/vault', { limit: 1, cursor: 'r3' })).resolves.toEqual({
      ok: true,
      entries: [{ revision: 'r2', shortRevision: 'r2', committedAt: '', author: '', subject: '', changedFiles: [] }],
      hasMore: true,
      nextCursor: 'r2',
    })
    expect(mocks.PoutineGitMock.vaultHistory).toHaveBeenCalledWith({
      root: '/vault',
      maxCount: 2,
      cursor: 'r3',
    })
  })

  it('forwards mobile file history paging requests and returns native page metadata', async () => {
    mocks.PoutineGitMock.fileHistory.mockResolvedValueOnce({
      entries: [{ revision: 'r1', shortRevision: 'r1', committedAt: '', subject: '', relativePath: 'task/task_abc.toml' }],
      hasMore: false,
    })
    const api = makeApi()

    await expect(api.objectGitHistory('/vault', '/vault/task/task_abc.toml', { limit: 1, cursor: 'r2' })).resolves.toEqual({
      ok: true,
      entries: [{ revision: 'r1', shortRevision: 'r1', committedAt: '', subject: '', relativePath: 'task/task_abc.toml' }],
      hasMore: false,
    })
    expect(mocks.PoutineGitMock.fileHistory).toHaveBeenCalledWith({
      path: 'task/task_abc.toml',
      root: '/vault',
      maxCount: 2,
      cursor: 'r2',
    })
  })

  it('normalizes mobile object git version and restore paths before calling native git', async () => {
    mocks.PoutineGitMock.fileAtRevision.mockResolvedValue({ content: 'old' })
    mocks.PoutineGitMock.restoreFileVersion.mockResolvedValueOnce({ ok: true, content: 'old' })
    const api = makeApi()

    await api.objectGitVersion('/vault', '/vault/task/task_abc.toml', 'abc123')
    await api.restoreObjectGitVersion('/vault', '/vault/task/task_abc.toml', 'abc123')

    expect(mocks.PoutineGitMock.fileAtRevision).toHaveBeenCalledWith({
      path: 'task/task_abc.toml',
      root: '/vault',
      revision: 'abc123',
    })
    expect(mocks.PoutineGitMock.restoreFileVersion).toHaveBeenCalledWith({
      path: 'task/task_abc.toml',
      root: '/vault',
      revision: 'abc123',
    })
  })

  it.each([
    ['an empty version (FR83)', { content: '  \n' }, 'version-empty'],
  ])('refuses to restore %s over the current object, never calling the native restore', async (_label, version, reason) => {
    mocks.PoutineGitMock.fileAtRevision.mockResolvedValueOnce(version)
    mocks.PoutineGitMock.restoreFileVersion.mockClear()
    const api = makeApi()

    expect(await api.restoreObjectGitVersion('/vault', '/vault/task/task_abc.toml', 'abc123')).toEqual({ ok: false, reason })
    expect(mocks.PoutineGitMock.restoreFileVersion).not.toHaveBeenCalled()
  })

  it('shows a binary file\'s version by its size, and restores its exact bytes natively (S4)', async () => {
    mocks.PoutineGitMock.fileAtRevision.mockResolvedValueOnce({ binary: true, byteCount: 2048 })
    expect(await makeApi().objectGitVersion('/vault', '/vault/attachment/photo.png', 'abc123')).toEqual({ ok: true, binary: { byteCount: 2048 } })
    mocks.PoutineGitMock.fileAtRevision.mockResolvedValueOnce({ binary: true, byteCount: 2048 })
    mocks.PoutineGitMock.restoreFileVersion.mockResolvedValueOnce({ ok: true, binary: true, byteCount: 2048 })
    expect(await makeApi().restoreObjectGitVersion('/vault', '/vault/attachment/photo.png', 'abc123')).toEqual({ ok: true, binary: { byteCount: 2048 } })
    expect(mocks.PoutineGitMock.restoreFileVersion).toHaveBeenCalledWith({ path: 'attachment/photo.png', root: '/vault', revision: 'abc123' })
  })

  it('uses the native destructive confirmation plugin', async () => {
    const api = makeApi()

    await expect(api.confirmDestructive({
      title: 'Delete task',
      message: 'This cannot be undone.',
      confirmTitle: 'Delete',
    })).resolves.toEqual({ confirmed: true })

    expect(mocks.PoutineDialogMock.confirmDestructive).toHaveBeenCalledWith({
      title: 'Delete task',
      message: 'This cannot be undone.',
      confirmTitle: 'Delete',
    })
  })

  describe('app settings change announcements (iPad windows)', () => {
    afterEach(() => {
      mocks.PoutineVaultMock.readFile.mockReset()
      mocks.PoutineVaultMock.bootstrap.mockReset()
      mocks.PoutineVaultMock.addListener.mockReset()
    })

    function installSettingsFile() {
      let settings: Record<string, unknown> = { theme: 'system' }
      mocks.PoutineVaultMock.bootstrap.mockResolvedValue({ status: 'ready', repoPath: '/vault', gitBackendAvailable: true })
      mocks.PoutineVaultMock.readFile.mockImplementation(async ({ path }: { path: string }) => {
        if (path === 'settings/app-settings.json') return { content: JSON.stringify(settings) }
        if (path === 'settings/session-state.json') return { content: '{}' }
        throw new Error(`Unexpected path: ${path}`)
      })
      return {
        set(next: Record<string, unknown>) { settings = next },
      }
    }

    /** The settings watch awaits the write queue and the file read; eight turns is not enough. */
    async function flushSettingsWatch() {
      for (let round = 0; round < 4; round += 1) await flushCommitQueue()
    }

    async function bootedApi() {
      const file = installSettingsFile()
      const api = new CapacitorPlatformApi()
      await api.readAppSettings()
      return { api, file }
    }

    it('announces a key another window changed', async () => {
      const { api, file } = await bootedApi()
      const listener = vi.fn()
      const native = await captureNativeVaultFilesChangedListener()
      api.onAppSettingsChanged(listener)
      await native.ready()
      await flushSettingsWatch()
      file.set({ theme: 'dark' })
      native.emit({ root: '/vault', source: 'external', jobId: 1, changes: [{ relativePath: 'settings/app-settings.json', event: 'change' }] })
      await flushSettingsWatch()
      expect(listener).toHaveBeenCalledOnce()
      expect(listener).toHaveBeenCalledWith({ keys: ['theme'], values: { theme: 'dark' } })
    })

    it('ignores a job that names another file', async () => {
      const { api } = await bootedApi()
      const listener = vi.fn()
      const native = await captureNativeVaultFilesChangedListener()
      api.onAppSettingsChanged(listener)
      await native.ready()
      await flushSettingsWatch()
      const reads = mocks.PoutineVaultMock.readFile.mock.calls.length
      native.emit({ root: '/vault', source: 'external', jobId: 2, changes: [{ relativePath: 'notes/a.md', event: 'change' }] })
      await flushSettingsWatch()
      expect(listener).not.toHaveBeenCalled()
      expect(mocks.PoutineVaultMock.readFile.mock.calls).toHaveLength(reads)
    })

    it('announces nothing when the content is the same', async () => {
      const { api } = await bootedApi()
      const listener = vi.fn()
      const native = await captureNativeVaultFilesChangedListener()
      api.onAppSettingsChanged(listener)
      await native.ready()
      await flushSettingsWatch()
      const same = { root: '/vault', source: 'external', jobId: 3, changes: [{ relativePath: 'settings/app-settings.json', event: 'change' }] }
      native.emit(same)
      await flushSettingsWatch()
      native.emit(same)
      await flushSettingsWatch()
      const appReads = mocks.PoutineVaultMock.readFile.mock.calls.filter(([request]) => request?.path === 'settings/app-settings.json')
      // Boot, the baseline, and both identical jobs: the file was read and nothing differed.
      expect(appReads).toHaveLength(4)
      expect(listener).not.toHaveBeenCalled()
    })

    it('serves every subscriber with one native listener', async () => {
      const { api } = await bootedApi()
      const native = await captureNativeVaultFilesChangedListener()
      const stopA = api.onAppSettingsChanged(vi.fn())
      const stopB = api.onAppSettingsChanged(vi.fn())
      await native.ready()
      await flushSettingsWatch()
      const vaultFilesChanged = mocks.PoutineVaultMock.addListener.mock.calls.filter((call) => call[0] === 'vaultFilesChanged')
      expect(vaultFilesChanged).toHaveLength(1)
      stopA()
      stopB()
    })

    it('stops listening when the last subscriber leaves', async () => {
      const { api } = await bootedApi()
      const native = await captureNativeVaultFilesChangedListener()
      const stopA = api.onAppSettingsChanged(vi.fn())
      const stopB = api.onAppSettingsChanged(vi.fn())
      await native.ready()
      await flushSettingsWatch()
      stopA()
      stopB()
      expect(native.remove).toHaveBeenCalledOnce()
    })
  })
})

describe('CapacitorPlatformApi remote images (SEC-2)', () => {
  it('downloads through PoutineImage.fetchRemote and hands back the bytes, or the reason', async () => {
    const api = new CapacitorPlatformApi()
    mocks.PoutineImageMock.fetchRemote.mockResolvedValueOnce({ ok: true, data: btoa(String.fromCharCode(0x89, 0x50)), mimeType: 'image/png', status: 200 })
    await expect(api.fetchRemoteImage('https://images.example.com/a.png')).resolves.toEqual({ ok: true, bytes: Uint8Array.from([0x89, 0x50]), mimeType: 'image/png' })
    expect(mocks.PoutineImageMock.fetchRemote).toHaveBeenCalledWith({ url: 'https://images.example.com/a.png' })
    mocks.PoutineImageMock.fetchRemote.mockResolvedValueOnce({ ok: false, reason: 'http-error', status: 404 })
    await expect(api.fetchRemoteImage('https://images.example.com/missing.png')).resolves.toEqual({ ok: false, reason: 'http-error', status: 404 })
  })

  it('reads a page through PoutineImage.recognizePage, the bytes sent as base64, and tags the engine', async () => {
    const api = new CapacitorPlatformApi()
    const blocks = [{ text: 'Invoice 4821', box: { x: 0.1, y: 0.2, w: 0.5, h: 0.05 }, confidence: 0.9 }]
    mocks.PoutineImageMock.recognizePage.mockResolvedValueOnce({ text: 'Invoice 4821', markdown: 'Invoice 4821', blocks })
    await expect(api.recognizePage(Uint8Array.from([0x89, 0x50]))).resolves.toEqual({ engine: 'apple-vision', text: 'Invoice 4821', markdown: 'Invoice 4821', blocks })
    expect(mocks.PoutineImageMock.recognizePage).toHaveBeenCalledWith({ data: btoa(String.fromCharCode(0x89, 0x50)) })
  })

  it('straightens a photographed page through PoutineImage.correctDocument: bytes back, or null when no page was found', async () => {
    const api = new CapacitorPlatformApi()
    mocks.PoutineImageMock.correctDocument.mockResolvedValueOnce({ data: btoa(String.fromCharCode(0xff, 0xd8)) })
    await expect(api.correctDocumentImage(Uint8Array.from([1]))).resolves.toEqual(Uint8Array.from([0xff, 0xd8]))
    expect(mocks.PoutineImageMock.correctDocument).toHaveBeenCalledWith({ data: btoa(String.fromCharCode(1)) })
    mocks.PoutineImageMock.correctDocument.mockResolvedValueOnce({})
    await expect(api.correctDocumentImage(Uint8Array.from([1]))).resolves.toBeNull()
  })

  it('captures pages through PoutineImage.capturePages: JPEG bytes per page, cancelled when none came back, a camera-unavailable rejection passed on', async () => {
    const api = new CapacitorPlatformApi()
    mocks.PoutineImageMock.capturePages.mockResolvedValueOnce({ pages: [{ data: btoa(String.fromCharCode(0xff, 0xd8)), width: 30, height: 40 }, { data: btoa(String.fromCharCode(0xff, 0xd9)), width: 31, height: 41 }] })
    await expect(api.capturePages({ mode: 'document', purpose: 'source' })).resolves.toEqual({ pages: [
      { bytes: Uint8Array.from([0xff, 0xd8]), width: 30, height: 40, mimeType: 'image/jpeg' },
      { bytes: Uint8Array.from([0xff, 0xd9]), width: 31, height: 41, mimeType: 'image/jpeg' },
    ] })
    expect(mocks.PoutineImageMock.capturePages).toHaveBeenCalledWith({ mode: 'document' })
    mocks.PoutineImageMock.capturePages.mockResolvedValueOnce({ cancelled: true })
    await expect(api.capturePages({ mode: 'photo', purpose: 'chat' })).resolves.toEqual({ cancelled: true })
    mocks.PoutineImageMock.capturePages.mockRejectedValueOnce(Object.assign(new Error('no camera'), { code: 'camera-unavailable' }))
    await expect(api.capturePages({ mode: 'photo', purpose: 'chat' })).rejects.toMatchObject({ code: 'camera-unavailable' })
  })
})

describe('CapacitorPlatformApi provider keys', () => {
  afterEach(() => { vi.clearAllMocks() })

  it('reports presence by provider and refuses a status with an unreadable key', async () => {
    mocks.PoutineProviderMock.providerKeyStatus.mockResolvedValueOnce({ saved: { anthropic: true }, unreadable: [] })
    expect(await new CapacitorPlatformApi().providerKeyStatus()).toEqual({ anthropic: true, openai: false, azure: false, openaiCompatible: false })
    mocks.PoutineProviderMock.providerKeyStatus.mockResolvedValueOnce({ saved: {}, unreadable: ['openai'] })
    await expect(new CapacitorPlatformApi().providerKeyStatus()).rejects.toThrow(/could not be read/)
  })

  it('binds a key to its endpoint when one is given', async () => {
    await new CapacitorPlatformApi().setProviderKey('azure', 'k', 'https://x.openai.azure.com')
    expect(mocks.PoutineProviderMock.setProviderKey).toHaveBeenCalledWith({ provider: 'azure', value: 'k', destination: 'https://x.openai.azure.com' })
  })

  it('tests a key with one GET and types the answer', async () => {
    const api = new CapacitorPlatformApi()
    mocks.PoutineProviderMock.send.mockResolvedValueOnce({ status: 200, body: '' })
    expect(await api.testProviderKey('anthropic')).toEqual({ kind: 'ok' })
    expect(mocks.PoutineProviderMock.send).toHaveBeenCalledWith({ provider: 'anthropic', path: '/v1/models?limit=1', method: 'GET', anthropicVersion: '2023-06-01' })
    mocks.PoutineProviderMock.send.mockResolvedValueOnce({ status: 401, body: '' })
    expect(await api.testProviderKey('openai')).toEqual({ kind: 'badKey', status: 401 })
    mocks.PoutineProviderMock.send.mockRejectedValueOnce(new Error('The provider request failed.'))
    expect(await api.testProviderKey('openai')).toEqual({ kind: 'unreachable', reason: 'The provider request failed.' })
  })
})
