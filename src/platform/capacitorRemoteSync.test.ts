// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SyncEvent } from './syncBridgeTypes'

const lanSync = vi.hoisted(() => ({
  remoteTokenStatus: vi.fn(async () => ({ saved: true })),
  setRemoteToken: vi.fn(async () => ({ ok: true })),
  deleteRemoteToken: vi.fn(async () => ({ ok: true })),
  setRemoteSyncConfig: vi.fn(async () => ({ ok: true })),
  remoteSyncNow: vi.fn(async () => ({ status: 'complete', message: 'Pushed to the remote (abc).', pushedHead: 'abc' })),
  remoteSyncVerify: vi.fn(async () => ({ status: 'matched', message: 'The remote already syncs this vault.' })),
  eraseRemoteNoteHistory: vi.fn(async () => ({ status: 'complete', message: '2 commits would change.', rewrittenCommits: 2 })),
  addListener: vi.fn(async () => ({ remove: async () => undefined })),
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => (name === 'PoutineLanSync' ? lanSync : {})),
}))

// A fake iOS host that registers every plugin (isNativePluginAvailable, APP-3, reads it).
vi.stubGlobal('Capacitor', { isPluginAvailable: () => true })

import { CapacitorPlatformApi } from './capacitorPlatformApi'

async function eventFor(api: CapacitorPlatformApi, commandId: string, run: () => Promise<unknown>): Promise<SyncEvent> {
  const events: SyncEvent[] = []
  const unsubscribe = await api.onLanSyncEvent?.((event) => { events.push(event) })
  await run()
  await vi.waitFor(() => expect(events.some((event) => event.commandId === commandId)).toBe(true))
  unsubscribe?.()
  return events.find((event) => event.commandId === commandId) as SyncEvent
}

describe('iOS Remote Sync (docs/shared-vaults-design.md, decision 5)', () => {
  afterEach(() => { vi.clearAllMocks() })

  it('keeps a typed token in the Keychain under the vault key and configures the native round', async () => {
    const api = new CapacitorPlatformApi()
    const event = await eventFor(api, 'cfg', () => api.lanSyncCommand({ id: 'cfg', command: 'set_remote_sync_config', remoteUrl: 'https://gitlab.example.com/team/vault.git', remoteToken: 'tok', remoteTokenVaultKey: 'vault_a' }))
    expect(lanSync.setRemoteToken).toHaveBeenCalledWith({ vaultKey: 'vault_a', token: 'tok' })
    expect(lanSync.setRemoteSyncConfig).toHaveBeenCalledWith({ vaultKey: 'vault_a', remoteUrl: 'https://gitlab.example.com/team/vault.git' })
    expect(event).toMatchObject({ kind: 'remote_sync_status', status: 'complete', errorCode: 'configured' })
  })

  it('runs a round natively and reports it under the command id', async () => {
    const api = new CapacitorPlatformApi()
    const event = await eventFor(api, 'now', () => api.lanSyncCommand({ id: 'now', command: 'remote_sync_now' }))
    expect(lanSync.remoteSyncNow).toHaveBeenCalledWith({ pushOnly: false })
    expect(event).toMatchObject({ kind: 'remote_sync_status', status: 'complete', message: 'Pushed to the remote (abc).', direction: 'remote' })
  })

  it('reports a refused remote as an error, never as connected', async () => {
    lanSync.remoteSyncVerify.mockRejectedValueOnce(new Error('This remote already syncs a different vault.'))
    const api = new CapacitorPlatformApi()
    const event = await eventFor(api, 'ver', () => api.lanSyncCommand({ id: 'ver', command: 'remote_sync_verify', remoteUrl: 'https://gitlab.example.com/team/other.git', remoteTokenVaultKey: 'vault_a' }))
    expect(event).toMatchObject({ status: 'error', message: 'This remote already syncs a different vault.' })
  })

  it('reads and deletes the token only by vault key', async () => {
    const api = new CapacitorPlatformApi()
    expect(await api.remoteSyncTokenStatus('vault_a')).toEqual({ saved: true })
    await api.deleteRemoteSyncToken('vault_a')
    expect(lanSync.deleteRemoteToken).toHaveBeenCalledWith({ vaultKey: 'vault_a' })
  })
})

describe('iOS LAN sync failure events (W1 errorClass)', () => {
  it('carries the native errorClass of a transport error and a failed sync into the SyncEvent', async () => {
    const listeners = new Map<string, (data: Record<string, unknown>) => void>()
    lanSync.addListener.mockImplementation((async (eventName: string, listener: (data: Record<string, unknown>) => void) => {
      listeners.set(eventName, listener)
      return { remove: async () => undefined }
    }) as never)
    const events: SyncEvent[] = []
    const unsubscribe = await new CapacitorPlatformApi().onLanSyncEvent?.((event) => { events.push(event) })
    listeners.get('syncTransportError')?.({ message: 'Refused a malformed or unauthentic encrypted LAN frame.', errorClass: 'security' })
    listeners.get('syncCompleted')?.({ status: 'error', message: 'Timed out.', errorClass: 'transient', changedPaths: [] })
    listeners.get('syncCompleted')?.({ status: 'complete', changedPaths: [] })
    listeners.get('syncTransportError')?.({ message: 'Show pairing code failed: keys unavailable.', errorClass: 'pairing', advertiseFailure: true })
    listeners.get('syncCompleted')?.({ status: 'complete', changedPaths: [], headsOnly: true })
    unsubscribe?.()
    expect(events.map((event) => [event.kind, event.errorClass, event.advertiseFailure, event.headsOnly])).toEqual([
      ['sync_transport_error', 'security', undefined, undefined],
      ['sync_complete', 'transient', undefined, undefined],
      ['sync_complete', undefined, undefined, undefined],
      ['sync_transport_error', 'pairing', true, undefined],
      ['sync_complete', undefined, undefined, true],
    ])
  })

  it('turns the native unpairNoticeRefused event into a security warning with the unpair errorCode', async () => {
    const listeners = new Map<string, (data: Record<string, unknown>) => void>()
    lanSync.addListener.mockImplementation((async (eventName: string, listener: (data: Record<string, unknown>) => void) => {
      listeners.set(eventName, listener)
      return { remove: async () => undefined }
    }) as never)
    const events: SyncEvent[] = []
    const unsubscribe = await new CapacitorPlatformApi().onLanSyncEvent?.((event) => { events.push(event) })
    listeners.get('unpairNoticeRefused')?.({ deviceId: 'mac_alex', message: 'Invalid envelope.' })
    unsubscribe?.()
    expect(events).toEqual([{ kind: 'security_warning', errorCode: 'unpair_notice_refused', message: 'Invalid envelope.', device: { id: 'mac_alex', name: 'mac_alex' } }])
  })
})
