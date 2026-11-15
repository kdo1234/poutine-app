// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createLanSyncStatusTracker, lanSyncPeerStatus } from './lanSyncPeerStatus'
import { at } from '../test/at';

const NOW = Date.parse('2026-09-26T12:00:00Z')

describe('lanSyncPeerStatus (feeds the sync status indicator)', () => {
  const base = { deviceId: 'iphone', name: 'iPhone', reachable: true, syncing: false, conflict: false, autoEnabled: true, pendingChanges: false, now: NOW }

  it('says the peer must open Poutine when changes wait for an unreachable peer', () => {
    expect(lanSyncPeerStatus({ ...base, reachable: false, pendingChanges: true })).toMatchObject({ state: 'waiting', label: 'Waiting for iPhone to open Poutine' })
  })

  it('shows last synced per device', () => {
    expect(lanSyncPeerStatus({ ...base, lastSyncedAt: '2026-09-26T11:57:00Z' })).toMatchObject({ state: 'synced', label: 'Synced 3 minutes ago' })
  })

  it('orders off > conflict > syncing > pending', () => {
    expect(lanSyncPeerStatus({ ...base, autoEnabled: false, conflict: true }).state).toBe('off')
    expect(lanSyncPeerStatus({ ...base, conflict: true, syncing: true }).state).toBe('conflict')
    expect(lanSyncPeerStatus({ ...base, syncing: true, pendingChanges: true }).state).toBe('syncing')
    expect(lanSyncPeerStatus({ ...base, pendingChanges: true })).toMatchObject({ state: 'pending', label: 'Changes waiting to sync' })
  })
})

describe('createLanSyncStatusTracker', () => {
  it('tracks pending changes, reachability and last synced from the LAN event stream', () => {
    let now = NOW
    const tracker = createLanSyncStatusTracker({ now: () => now })
    const seen: number[] = []
    tracker.subscribe(() => seen.push(1))
    tracker.setPeers([{ id: 'iphone', name: 'iPhone' }])
    tracker.localCommitted()
    expect(tracker.snapshot()[0]).toMatchObject({ state: 'waiting', pendingChanges: true })
    tracker.event({ kind: 'sync_peer_connected', device: { id: 'iphone', name: 'iPhone' } } as never)
    expect(at(tracker.snapshot(), 0).state).toBe('pending')
    tracker.syncStarted('iphone')
    expect(at(tracker.snapshot(), 0).state).toBe('syncing')
    now += 60_000
    tracker.event({ kind: 'sync_complete', status: 'complete', device: { id: 'iphone', name: 'iPhone' } } as never)
    expect(tracker.snapshot()[0]).toMatchObject({ state: 'synced', pendingChanges: false, lastSyncedAt: new Date(now).toISOString() })
    tracker.event({ kind: 'sync_peer_disconnected', device: { id: 'iphone', name: 'iPhone' } } as never)
    expect(at(tracker.snapshot(), 0).reachable).toBe(false)
    expect(seen.length).toBeGreaterThan(3)
  })

  it('keeps changes pending after a heads-only push until the peer pulls, by the native headsOnly flag', () => {
    const tracker = createLanSyncStatusTracker({ now: () => NOW })
    tracker.setPeers([{ id: 'mac', name: 'Mac' }])
    tracker.localCommitted()
    tracker.event({ kind: 'sync_complete', status: 'complete', headsOnly: true, changedPaths: [], device: { id: 'mac', name: 'Mac' } })
    expect(at(tracker.snapshot(), 0).pendingChanges).toBe(true)
    tracker.event({ kind: 'sync_complete', status: 'complete', passive: true, changedPaths: [], device: { id: 'mac', name: 'Mac' } })
    expect(at(tracker.snapshot(), 0).pendingChanges).toBe(false)
    // A real sync with the same status, paths and message text is not a heads-only push.
    tracker.localCommitted()
    tracker.event({ kind: 'sync_complete', status: 'complete', message: 'Notified Mac; it will sync back.', changedPaths: [], device: { id: 'mac', name: 'Mac' } })
    expect(at(tracker.snapshot(), 0).pendingChanges).toBe(false)
  })

  it('reports conflicts and the off switch', () => {
    const tracker = createLanSyncStatusTracker({ now: () => NOW })
    tracker.setPeers([{ id: 'mac', name: 'Mac' }])
    tracker.event({ kind: 'sync_complete', status: 'conflict', device: { id: 'mac', name: 'Mac' } } as never)
    expect(at(tracker.snapshot(), 0).state).toBe('conflict')
    tracker.setAutoEnabled(false)
    expect(at(tracker.snapshot(), 0).state).toBe('off')
  })
})
