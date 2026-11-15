// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  autoSyncDeviceStatus,
  autoSyncLastRunFromSettings,
  autoSyncStatus,
} from './autoSyncCoordinator'
import type { SyncPairedDevice } from './syncStateMachine'

const ipad: SyncPairedDevice = {
  id: 'ipad_alex',
  name: "Alex's iPad",
  publicKey: 'ipad-public-key',
  keyAgreementPublicKey: 'ipad-sync-key',
}

describe('bluetooth auto sync coordinator', () => {
  it('normalizes local-only app settings', () => {
    expect(autoSyncLastRunFromSettings({
      ipad_alex: '2026-06-01T12:00:00.000Z',
      stale: 'not-a-date',
      empty: '',
    })).toEqual({ ipad_alex: '2026-06-01T12:00:00.000Z' })
  })

  it('pauses autosync for conflict-blocked peers', () => {
    expect(autoSyncStatus({
      enabled: true,
      pairedDevices: [ipad],
      reachableDeviceIds: new Set(['ipad_alex']),
      lastRunByDevice: {},
      blockedDeviceIds: new Set(['ipad_alex']),
    })).toEqual({ kind: 'conflict', message: 'Conflict needs review.' })
  })

  it('describes per-device autosync status', () => {
    expect(autoSyncDeviceStatus({
      device: ipad,
      reachable: true,
      lastRunByDevice: { ipad_alex: '2026-06-01T11:57:00.000Z' },
      now: Date.parse('2026-06-01T12:00:00.000Z'),
    })).toBe('Nearby · Auto-synced 3 minutes ago')
  })
})
