/**
 * L2: decides WHEN the Mac wakes a paired iPhone/iPad with a silent push — whenever
 * the helper reports that the device lacks this Mac's latest commit (`peers_pending`,
 * re-reported per new commit) and it is not connected right now (a connected device
 * gets the commit pushed over the LAN directly). The sender coalesces to at most one
 * push per device per 5 minutes.
 *
 * Tokens come from the device itself over the authenticated pairing channel (helper
 * `peer_wake_info`, persisted in the helper's trust store and listed with the paired
 * devices); they stay in main and are never exposed to the renderer.
 */
import type { ApnsEnvironment, ApnsPushDevice, ApnsPushResult } from '../src/platform/lanBackgroundSyncTypes'
import type { LanPeerWakeInfo, SyncEvent } from '../src/app/syncBridge'
import type { ApnsSender, ApnsTarget } from './apnsSender'
import { nowDate } from '../src/domain/dateKeys'

export type ApnsPeer = { deviceId: string; deviceName?: string; wake?: LanPeerWakeInfo }

export type ApnsWakeDispatcherOptions = {
  sender: ApnsSender
  /** The helper's paired devices with their stored wake info (list_paired_devices). */
  loadPeers: () => Promise<ApnsPeer[]>
  onPush?: (deviceId: string, result: ApnsPushResult) => void
}

export type ApnsWakeDispatcher = {
  noteHelperEvent(event: SyncEvent): void
  testPush(deviceId: string): Promise<ApnsPushResult>
  devices(): ApnsPushDevice[]
  /** Re-read the paired devices (after pairing / unpairing). */
  refreshPeers(): Promise<void>
}

function pushTarget(wake: LanPeerWakeInfo | undefined): ApnsTarget | null {
  if (!wake?.apnsToken || !wake.apnsTopic) return null
  const environment: ApnsEnvironment = wake.apnsEnvironment === 'production' ? 'production' : 'development'
  return { deviceToken: wake.apnsToken, topic: wake.apnsTopic, environment }
}

export function createApnsWakeDispatcher(options: ApnsWakeDispatcherOptions): ApnsWakeDispatcher {
  const targets = new Map<string, ApnsTarget>()
  const names = new Map<string, string>()
  const lastPush = new Map<string, ApnsPushResult>()
  const connected = new Set<string>()
  const pendingByRepo = new Map<string, Set<string>>()
  let loaded: Promise<void> | null = null

  function isPending(deviceId: string) {
    for (const ids of pendingByRepo.values()) if (ids.has(deviceId)) return true
    return false
  }

  function learn(peer: ApnsPeer) {
    if (peer.deviceName) names.set(peer.deviceId, peer.deviceName)
    const target = pushTarget(peer.wake)
    if (target) targets.set(peer.deviceId, target)
  }

  function refreshPeers() {
    loaded = (async () => {
      try {
        const peers = await options.loadPeers()
        for (const peer of peers) learn(peer)
      } catch {
        loaded = null
      }
    })() // helper unavailable — retry on the next need
    return loaded
  }

  async function push(deviceId: string, force: boolean): Promise<ApnsPushResult> {
    if (!targets.has(deviceId)) await (loaded ?? refreshPeers())
    const target = targets.get(deviceId)
    if (!target) {
      return { status: 'failed', at: nowDate().toISOString(), reason: `${names.get(deviceId) ?? 'This device'} hasn't shared a push token yet (open Poutine on it once while on the same network).` }
    }
    const result = await options.sender.sendBackgroundPush(deviceId, target, { force })
    if (result.status === 'coalesced') return result
    lastPush.set(deviceId, result)
    if (result.status === 'unregistered') targets.delete(deviceId)
    options.onPush?.(deviceId, result)
    return result
  }

  function wake(deviceId: string) {
    if (connected.has(deviceId)) return
    if (!targets.has(deviceId) && loaded) return // known not to be push-capable
    void push(deviceId, false)
  }

  return {
    noteHelperEvent(event) {
      const deviceId = event.device?.id
      switch (event.kind) {
        case 'peer_wake_info':
          if (deviceId) learn({ deviceId, wake: event.wake })
          break
        case 'sync_peer_connected':
          if (deviceId) connected.add(deviceId)
          break
        case 'sync_peer_disconnected':
          if (deviceId) {
            connected.delete(deviceId)
            if (isPending(deviceId)) wake(deviceId)
          }
          break
        case 'paired':
        case 'revoked':
        case 'key_rotated':
          void refreshPeers()
          break
        case 'peers_pending': {
          const ids = event.deviceIds ?? []
          if (ids.length === 0) pendingByRepo.delete(event.repoPath ?? '')
          else pendingByRepo.set(event.repoPath ?? '', new Set(ids))
          for (const id of ids) wake(id)
          break
        }
        default:
          break
      }
    },
    testPush(deviceId) {
      return push(deviceId, true)
    },
    devices() {
      return [...targets.entries()]
        .map(([deviceId, target]) => ({
          deviceId,
          ...(names.has(deviceId) ? { deviceName: names.get(deviceId) } : {}),
          environment: target.environment,
          ...(lastPush.has(deviceId) ? { lastPush: lastPush.get(deviceId) } : {}),
        }))
        .sort((a, b) => a.deviceId.localeCompare(b.deviceId))
    },
    async refreshPeers() {
      await refreshPeers()
    },
  }
}
