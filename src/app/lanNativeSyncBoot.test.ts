// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { bootNativeLanSync, followLanReachability } from './lanNativeSyncBoot'

function deps(settings: Record<string, unknown> | null, paired = 0) {
  const calls: unknown[] = []
  return {
    calls,
    deps: {
      readSettings: async () => settings,
      configure: (config: { deviceId: string; deviceName: string; repoPath: string }) => { calls.push(['configure', config]) },
      send: async (command: { command: string; enabled?: boolean; reason?: string }) => { calls.push(['send', command]); return undefined },
      countPairedDevices: async () => paired,
    },
  }
}

const identity = { bluetoothDeviceIdentity: { deviceId: 'mac-1', deviceName: 'Studio' } }

describe('native LAN sync boot (no Sync panel needed)', () => {
  it('configures the helper, applies the auto-sync switch and starts the transport for a primed Mac', async () => {
    const { deps: d, calls } = deps({ ...identity, lanTransportPrimed: true })
    await expect(bootNativeLanSync({ ...d, vaultPath: '/vault' })).resolves.toBe('started')
    expect(calls).toEqual([
      ['configure', { deviceId: 'mac-1', deviceName: 'Studio', repoPath: '/vault' }],
      ['send', { command: 'set_auto_sync', enabled: true }],
      ['send', { command: 'start_sync_transport', reason: 'auto' }],
    ])
  })

  it('passes the off switch to the helper', async () => {
    const { deps: d, calls } = deps({ ...identity, lanTransportPrimed: true, autoLanSyncEnabled: false })
    await bootNativeLanSync({ ...d, vaultPath: '/vault' })
    expect(calls).toContainEqual(['send', { command: 'set_auto_sync', enabled: false }])
  })

  it('does nothing for a Mac that never used LAN sync (no identity) — no Local Network prompt', async () => {
    const { deps: d, calls } = deps({})
    await expect(bootNativeLanSync({ ...d, vaultPath: '/vault' })).resolves.toBe('skipped')
    expect(calls).toEqual([])
  })

  it('configures but does not start the transport when not primed and nothing is paired', async () => {
    const { deps: d, calls } = deps({ ...identity })
    await expect(bootNativeLanSync({ ...d, vaultPath: '/vault' })).resolves.toBe('configured')
    expect(calls.map((call) => (call as [string, { command?: string }])[1].command ?? 'configure')).toEqual(['configure', 'set_auto_sync'])
  })

  it('waits for a vault path', async () => {
    const { deps: d, calls } = deps({ ...identity, lanTransportPrimed: true })
    await expect(bootNativeLanSync({ ...d, vaultPath: '' })).resolves.toBe('skipped')
    expect(calls).toEqual([])
  })

  it('iOS: applies the switch and starts the transport without a helper to configure (no identity needed)', async () => {
    const { deps: d, calls } = deps({ lanTransportPrimed: true, autoLanSyncEnabled: false })
    const { configure: _configure, ...mobile } = d
    await expect(bootNativeLanSync({ ...mobile, vaultPath: '/vault' })).resolves.toBe('started')
    expect(calls).toEqual([
      ['send', { command: 'set_auto_sync', enabled: false }],
      ['send', { command: 'start_sync_transport', reason: 'auto' }],
    ])
  })

  it('iOS: a paired device with auto-sync on starts the transport even before it was primed', async () => {
    const { deps: d, calls } = deps({}, 1)
    const { configure: _configure, ...mobile } = d
    await expect(bootNativeLanSync({ ...mobile, vaultPath: '/vault' })).resolves.toBe('started')
    expect(calls).toContainEqual(['send', { command: 'start_sync_transport', reason: 'auto' }])
  })
})

describe('LAN sync follows the reachability owner', () => {
  it('offline: auto-sync goes off once; back online: the saved switch returns and peers redial once', async () => {
    const sent: Array<{ command: string; enabled?: boolean }> = []
    let listener: ((state: 'online' | 'offline' | 'unknown') => void) | null = null
    const stop = followLanReachability({
      readSettings: async () => ({ autoLanSyncEnabled: true }),
      send: async (command) => { sent.push(command) },
      subscribe: (next) => { listener = next; return () => { listener = null } },
    })
    listener!('offline')
    listener!('offline')
    expect(sent).toEqual([{ command: 'set_auto_sync', enabled: false }])
    listener!('online')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent.slice(1)).toEqual([{ command: 'set_auto_sync', enabled: true }, { command: 'reconnect_peers' }])
    listener!('online')
    expect(sent).toHaveLength(3)
    stop()
    expect(listener).toBeNull()
  })
})
