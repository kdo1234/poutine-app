import { describe, expect, it } from 'vitest'
import { forRenderer, isRendererVisibleLanSyncEvent, lanSyncEventVaultRoot, pairedDevicesForRenderer } from './lanSyncEventTags'

describe('lanSyncEventVaultRoot (SEC-1, SEC-9)', () => {
  it('sends every event the helper tagged with a vault to that vault only', () => {
    expect(lanSyncEventVaultRoot({ kind: 'sync_complete', repoPath: '/vaults/A' })).toBe('/vaults/A')
    expect(lanSyncEventVaultRoot({ kind: 'conflicts', repoPath: '/vaults/B' })).toBe('/vaults/B')
    // The consent prompt, progress, errors and peer heads name one vault too: a window that never
    // opened it must neither see them nor answer the prompt for its own vault.
    const prompt = { kind: 'vault_join' as const, errorCode: 'needs_consent', repoPath: '/vaults/A', device: { id: 'ipad', name: 'iPad' } }
    expect(lanSyncEventVaultRoot(prompt)).toBe('/vaults/A')
    for (const kind of ['progress', 'error', 'heads', 'cancelled', 'sync_transport_error'] as const) {
      expect(lanSyncEventVaultRoot({ kind, repoPath: '/vaults/B' })).toBe('/vaults/B')
    }
  })

  it('sends device-level events and untagged command replies to every window', () => {
    expect(lanSyncEventVaultRoot({ kind: 'device_found' })).toBeNull()
    expect(lanSyncEventVaultRoot({ kind: 'paired' })).toBeNull()
    expect(lanSyncEventVaultRoot({ kind: 'progress', message: 'Reconnecting to peers.' })).toBeNull()
    expect(lanSyncEventVaultRoot({ kind: 'progress', repoPath: '' })).toBeNull()
  })

  it('sends an untagged vault-content event to no window (no launch-repo fallback)', () => {
    expect(lanSyncEventVaultRoot({ kind: 'sync_complete', changedPaths: [{ path: 'task/task_1.toml', status: 'M' }] })).toBe('')
    expect(lanSyncEventVaultRoot({ kind: 'remote_sync_status' })).toBe('')
  })
})

describe('isRendererVisibleLanSyncEvent (L2)', () => {
  it('keeps a peer\'s wake info (APNs token, MACs) in the main process', () => {
    expect(isRendererVisibleLanSyncEvent({ kind: 'peer_wake_info', device: { id: 'iphone', name: 'iphone' } })).toBe(false)
    expect(isRendererVisibleLanSyncEvent({ kind: 'peers_pending', deviceIds: ['iphone'] })).toBe(false)
    expect(isRendererVisibleLanSyncEvent({ kind: 'sync_complete' })).toBe(true)
  })
})

describe('forRenderer (L2)', () => {
  it('strips peers\' wake info (APNs tokens, MACs) from the paired-device list', () => {
    const wake = { apnsToken: 'ab'.repeat(32), apnsTopic: 'app.poutine.ios', apnsEnvironment: 'development', ethernetMACs: [] }
    const device = { deviceId: 'iphone', deviceName: 'iPhone', publicKey: 'AQID', keyAgreementPublicKey: 'AQID', keyId: 'k', isRevoked: false }
    const event = { kind: 'paired_devices' as const, pairedDevices: [{ ...device, wake }] }
    expect(forRenderer(event, 'evt_1')).toEqual({ kind: 'paired_devices', pairedDevices: [device], eventId: 'evt_1' })
    expect(pairedDevicesForRenderer([{ ...device, wake }])).toEqual([device])
  })

  it('stamps one event id that every window receives, so they log a device-level event once', () => {
    expect(forRenderer({ kind: 'sync_complete' }, 'evt_2')).toEqual({ kind: 'sync_complete', eventId: 'evt_2' })
  })
})
