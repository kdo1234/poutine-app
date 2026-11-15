// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureDeviceIdentity, keepLastingDeviceId, type DeviceIdentityPorts } from './deviceIdentity'
import { createLanSyncSetUp } from './lanSyncSetUp'
import { registerLanSyncIpc } from './lanSyncIpc'
import { registerAppIpc } from './appIpc'
import { createSecretStore, type SafeStorageLike } from './secretStore'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/**
 * Main's launch path with every Keychain door counted (KEYCHAIN-LAZY): the helper's lasting id
 * copy (one-shot runs), helper requests (its trust store and keys) and safeStorage (Poutine Safe
 * Storage). Wired the way electron/main.ts wires them.
 */
function launch(settings: { lanTransportPrimed?: boolean; deviceId?: string }) {
  const keychain = { lastingLoads: 0, lastingSaves: [] as string[], helperRequests: [] as string[], safeStorage: [] as string[] }
  const safeStorage: SafeStorageLike = {
    isAsyncEncryptionAvailable: async () => { keychain.safeStorage.push('available'); return true },
    encryptStringAsync: async (text) => { keychain.safeStorage.push('encrypt'); return Buffer.from(text) },
    decryptStringAsync: async (data) => { keychain.safeStorage.push('decrypt'); return { result: data.toString(), shouldReEncrypt: false } },
    getSelectedStorageBackend: () => 'keychain',
  }
  const dir = mkdtempSync(join(tmpdir(), 'keychain-lazy-'))
  dirs.push(dir)
  const secrets = createSecretStore({ safeStorage, dir: () => dir, platform: 'darwin' })
  let deviceId = ''
  const ports: DeviceIdentityPorts = {
    readIdentity: () => (settings.deviceId ? { deviceId: settings.deviceId } : undefined),
    writeDeviceId: (id) => { settings.deviceId = id },
    loadLastingId: async () => { keychain.lastingLoads += 1; return null },
    saveLastingId: async (id) => { keychain.lastingSaves.push(id) },
    newId: () => 'minted-device',
    syncSetUp: () => setUp.isSetUp(),
    reportCopyProblem: () => undefined,
  }
  const setUp = createLanSyncSetUp({
    readSetUp: () => settings.lanTransportPrimed === true,
    onSetUp: () => { if (deviceId) void keepLastingDeviceId(ports, deviceId) },
  })
  const handlers = new Map<string, Handler>()
  const ipc = { handle: (channel: string, fn: Handler) => { handlers.set(channel, fn) }, on: () => undefined }
  const sent: string[] = []
  registerLanSyncIpc(ipc as never, {
    assertTrustedVaultRoot: async (root: unknown) => String(root),
    windowHasVault: () => true,
    assertSenderVaultRoot: async (_id: number, root: unknown) => String(root),
    adoptDeviceIdentity: () => false,
    repos: { setWindowPrimary: () => ({ removed: [] }), mount: () => undefined, unmount: () => false, repoForWindow: () => '/vaults/Home' },
    markConfigured: () => undefined,
    reconcileHelperRepos: () => undefined,
    relaunchHelperForDeviceChange: () => undefined,
    preConfigureQueue: [],
    sendLanSyncCommand: (command: { command: string }) => { sent.push(command.command) },
    requestLanSyncResponse: vi.fn(async (command: string) => { keychain.helperRequests.push(command); return [] }),
    fillStoredRemoteSyncToken: async (command: unknown) => command,
    runHelperSyncSerialized: (command: { command: string }) => { sent.push(command.command) },
    pendingCommands: new Map(),
    pairingWaiters: new Map(),
    remoteSyncConfig: { set: () => undefined },
    lastRemoteSyncStartedAt: { set: () => undefined },
    syncSetUp: setUp,
  } as never)
  // The clipper's pairing code as main makes it: read, else made once and saved.
  const pairingCode = async () => {
    const stored = await secrets.get('browser-clip-pairing-code')
    if (stored) return stored
    await secrets.set('browser-clip-pairing-code', 'code_123456789012')
    return 'code_123456789012'
  }
  registerAppIpc(ipc as never, {
    browserExtensionStatusFromSettings: () => ({ latestVersion: '0.1.15', browsers: [] }),
    readAppSettings: async () => ({}),
    browserClipServerPort: () => 48735,
    browserClipPairingCode: pairingCode,
  } as never)
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({ sender: { id: 1 } }, ...args)
  return {
    keychain,
    sent,
    invoke,
    secrets,
    /** App ready, then a window's vault boot: the IPC every window sends with sync never set up. */
    async readyAndBootVault() {
      deviceId = await ensureDeviceIdentity(ports)
      await invoke('app:lanSyncConfigure', { deviceId, deviceName: 'Mac', repoPath: '/vaults/Home' })
      await invoke('app:lanSyncCommand', { id: 'a', command: 'set_auto_sync', enabled: true })
      await invoke('app:lanSyncCommand', { id: 'b', command: 'reconnect_peers' })
      const paired = await invoke('app:lanSyncListPairedDevices')
      const status = await invoke('app:browserExtensionStatus')
      await secrets.has('provider-openai')
      await secrets.get('apns-auth-key')
      await secrets.names('remote-sync-token')
      return { paired, status }
    },
  }
}

describe('launch and vault boot on a Mac that never set up sync (KEYCHAIN-LAZY)', () => {
  it('touch no Keychain item: no lasting id copy, no helper Keychain request, no safeStorage call', async () => {
    const app = launch({})
    const { paired, status } = await app.readyAndBootVault()
    expect(paired).toEqual([])
    expect(status).not.toHaveProperty('pairingCode')
    expect(app.keychain).toEqual({ lastingLoads: 0, lastingSaves: [], helperRequests: [], safeStorage: [] })
    // The helper still runs for the inbox: the boot's commands reach it.
    expect(app.sent).toEqual(['set_auto_sync', 'reconnect_peers'])
  })

  it.each([
    ['starts pairing', { command: 'advertise', pairingSessionId: 's1', nonce: 'n1' }],
    ['turns sync on', { command: 'start_sync_transport', reason: 'manual' }],
  ])('the first Keychain access comes when the user %s', async (_label, command) => {
    const app = launch({})
    await app.readyAndBootVault()
    void app.invoke('app:lanSyncCommand', { id: 'p', ...command })
    await vi.waitFor(() => expect(app.keychain.lastingSaves).toEqual(['minted-device']))
    await app.invoke('app:lanSyncListPairedDevices')
    expect(app.keychain.helperRequests).toEqual(['list_paired_devices'])
    expect(app.keychain.safeStorage).toEqual([])
  })

  it('a Mac that set up sync keeps the lasting copy at launch and lists its peers', async () => {
    const app = launch({ lanTransportPrimed: true, deviceId: 'device-a' })
    await app.readyAndBootVault()
    expect(app.keychain.lastingSaves).toEqual(['device-a'])
    expect(app.keychain.helperRequests).toEqual(['list_paired_devices'])
  })

  it('the clipper pairing code reads secure storage only when Settings asks for it', async () => {
    const app = launch({})
    await app.readyAndBootVault()
    await expect(app.invoke('app:browserClipPairingCode')).resolves.toEqual({ pairingCode: 'code_123456789012' })
    expect(app.keychain.safeStorage).toEqual(['available', 'encrypt'])
  })
})
