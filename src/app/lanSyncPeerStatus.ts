/**
 * Per-device LAN sync status for the sync status indicator (U2 renders it):
 * last synced, whether local changes are still waiting for that device, and
 * "Waiting for <device> to open Poutine" when it is not reachable. Pure model
 * + a small event-fed tracker; `lanSyncStatusStore` wires the tracker to the
 * platform and exposes `useLanSyncPeerStatuses()`.
 */
import { createChangeSignal } from '../domain/externalStore'
import { formatRelative } from '../domain/appLocale'
import type { LanSyncEvent } from './lanSyncBridge'
import { nowMs } from '../domain/dateKeys'

type LanSyncPeerState = 'off' | 'conflict' | 'syncing' | 'waiting' | 'pending' | 'synced' | 'never'

export type LanSyncPeerStatus = {
  deviceId: string
  name: string
  state: LanSyncPeerState
  reachable: boolean
  pendingChanges: boolean
  lastSyncedAt?: string
  label: string
}

export function lanSyncPeerStatus(input: {
  deviceId: string
  name: string
  reachable: boolean
  syncing: boolean
  conflict: boolean
  autoEnabled: boolean
  pendingChanges: boolean
  lastSyncedAt?: string
  now: number
}): LanSyncPeerStatus {
  const { deviceId, name, reachable, pendingChanges, lastSyncedAt } = input
  const status = (state: LanSyncPeerState, label: string): LanSyncPeerStatus => ({
    deviceId, name, state, reachable, pendingChanges, ...(lastSyncedAt ? { lastSyncedAt } : {}), label,
  })
  if (!input.autoEnabled) return status('off', 'Auto-sync is off')
  if (input.conflict) return status('conflict', 'Conflict needs review')
  if (input.syncing) return status('syncing', 'Syncing…')
  if (!reachable && (pendingChanges || !lastSyncedAt)) return status('waiting', `Waiting for ${name} to open Poutine`)
  if (pendingChanges) return status('pending', 'Changes waiting to sync')
  const last = Date.parse(lastSyncedAt ?? '')
  if (!Number.isNaN(last)) return status('synced', `Synced ${formatRelative(last, input.now)}`)
  return status('never', 'Not synced yet')
}

type PeerState = { name: string; reachable: boolean; pending: boolean; syncing: boolean; conflict: boolean; lastSyncedAt?: string }

const REACHABLE_KINDS = new Set(['sync_peer_connected', 'sync_peer_found', 'device_found', 'heads'])
const UNREACHABLE_KINDS = new Set(['sync_peer_disconnected', 'device_lost'])

export function createLanSyncStatusTracker(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => nowMs())
  const peers = new Map<string, PeerState>()
  const changes = createChangeSignal()
  let autoEnabled = true
  let cached: LanSyncPeerStatus[] | null = null

  function changed() {
    cached = null
    changes.notify()
  }

  function peer(deviceId: string) {
    return peers.get(deviceId)
  }

  return {
    subscribe(listener: () => void) {
      return changes.subscribe(listener)
    },
    /** Stable array between changes (safe for useSyncExternalStore). */
    snapshot(): LanSyncPeerStatus[] {
      cached ??= [...peers.entries()].map(([deviceId, state]) => lanSyncPeerStatus({
        deviceId, name: state.name, reachable: state.reachable, syncing: state.syncing, conflict: state.conflict,
        autoEnabled, pendingChanges: state.pending, lastSyncedAt: state.lastSyncedAt, now: now(),
      }))
      return cached
    },
    setPeers(list: { id: string; name: string; lastSyncedAt?: string }[]) {
      const next = new Map<string, PeerState>()
      for (const { id, name, lastSyncedAt } of list) {
        const existing = peers.get(id)
        next.set(id, existing ? { ...existing, name, lastSyncedAt: existing.lastSyncedAt ?? lastSyncedAt } : { name, reachable: false, pending: false, syncing: false, conflict: false, lastSyncedAt })
      }
      peers.clear()
      for (const [id, state] of next) peers.set(id, state)
      changed()
    },
    setAutoEnabled(enabled: boolean) {
      if (autoEnabled === enabled) return
      autoEnabled = enabled
      changed()
    },
    localCommitted() {
      for (const state of peers.values()) state.pending = true
      changed()
    },
    syncStarted(deviceId: string) {
      const state = peer(deviceId)
      if (!state) return
      state.syncing = true
      changed()
    },
    event(event: LanSyncEvent) {
      const deviceId = event.device?.id
      const state = deviceId ? peer(deviceId) : undefined
      if (!state) return
      if (REACHABLE_KINDS.has(event.kind)) state.reachable = true
      else if (UNREACHABLE_KINDS.has(event.kind)) state.reachable = false
      else if (event.kind === 'sync_complete') {
        state.syncing = false
        if (event.status === 'conflict') state.conflict = true
        else if (event.status !== 'error') {
          state.conflict = false
          state.reachable = true
          state.lastSyncedAt = new Date(now()).toISOString()
          // A heads-only push leaves local changes pending: the peer runs the real exchange.
          if (event.passive || event.headsOnly !== true) state.pending = false
        }
      } else if (event.kind === 'error' || event.kind === 'sync_transport_error') {
        state.syncing = false
      } else return
      changed()
    },
  }
}
