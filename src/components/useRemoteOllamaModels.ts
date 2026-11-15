/**
 * Mobile-only hook: models a PAIRED Mac shares from its Ollama over the encrypted LAN
 * relay (decision 8).
 *
 * Listens to the LAN sync event bridge for `peer_ollama` events (from the Mac's signed
 * heads; see src/app/remoteOllamaModels.ts for the trust gating rules), refreshes the
 * paired-device trust store, and lists the models installed on trusted peers. Desktop
 * returns an empty list — the Mac uses its local Ollama directly.
 */
import { useEffect, useRef, useState } from 'react'
import { isMobileBuild } from '../app/deviceClass'
import { isAbortError } from '../domain/errors'
import { useLatestAsync } from '../app/useLatestAsync'
import { platformCapabilities } from '../app/platformPolicy'
import { platformApi, platformCapability } from '../platform/platformApi'
import {
  applyRemoteOllamaSyncEvent,
  listRemoteOllamaModels,
  pairedOllamaDeviceRows,
  pairedRemoteOllamaPeers,
  type PairedDeviceSummary,
  type RemoteOllamaPeer,
} from '../app/remoteOllamaModels'
import type { ModelConfig } from '../domain/types'
import { decodeJsonOrThrow, isStringArray } from '../domain/jsonDecode'

const noModels: ModelConfig[] = []

/** `allowed` is the Settings switch: off, no paired Mac's models are listed or used. */
export function useRemoteOllamaModels(allowed = true) {
  const [peers, setPeers] = useState<Record<string, RemoteOllamaPeer>>({})
  const enabled = isMobileBuild()
  // The last device list answered: a ref for the async callback (a failure keeps it) and state for the render.
  const pairedHold = useRef<PairedDeviceSummary[]>([])
  const [heldPaired, setHeldPaired] = useState<PairedDeviceSummary[]>([])
  // Overlapping pairing events: only the latest device list is applied. A failure keeps the last list.
  const paired = useLatestAsync(
    enabled ? async () => {
      try {
        const devices = await platformCapability('lanSync')?.listBluetoothPairedDevices() ?? []
        const next = devices.map((device) => ({ deviceId: device.deviceId, isRevoked: device.isRevoked, ...(device.deviceName ? { deviceName: device.deviceName } : {}) }))
        pairedHold.current = next
        setHeldPaired(next)
        return next
      } catch (error) {
        if (isAbortError(error)) throw error
        return pairedHold.current
      }
    } : null,
    [enabled],
    { keepPrevious: true },
  )
  const pairedDevices = paired.state.phase === 'ready' ? paired.state.value : heldPaired
  const { retry: retryPaired } = paired

  useEffect(() => {
    if (!enabled) return
    const api = platformApi()
    const unsubscribe = api?.onLanSyncEvent?.((event) => {
      setPeers((current) => applyRemoteOllamaSyncEvent(current, event))
      // Pairing/unpairing changes the trust gate — refresh the store view.
      if (event.kind === 'paired' || event.kind === 'unpair_notice' || event.kind === 'paired_devices_cleared') retryPaired()
    })
    return () => unsubscribe?.()
  }, [enabled, retryPaired])

  // The trusted peers as a stable key: the listing reruns only when the set changes.
  const trustedIds = pairedRemoteOllamaPeers(peers, pairedDevices).map((peer) => peer.deviceId)
  const trustedKey = allowed && trustedIds.length ? JSON.stringify(trustedIds) : ''
  // The last listing, with the peer set it was made for: a listing for another set (or none)
  // never shows, so models of a peer that is no longer trusted vanish at once.
  const [listing, setListing] = useState<{ key: string; models: ModelConfig[] }>({ key: '', models: [] })

  useEffect(() => {
    if (!enabled || !trustedKey) return
    const controller = new AbortController()
    const trustedPeers: RemoteOllamaPeer[] = decodeJsonOrThrow(trustedKey, isStringArray).map((deviceId) => ({ deviceId }))
    void (async () => {
      try {
        const models = await listRemoteOllamaModels(trustedPeers, controller.signal)
        if (!controller.signal.aborted) setListing({ key: trustedKey, models })
      } catch {
        // best-effort: a remote model listing is extra, and a cancelled listing is ignored
      }
    })()
    return () => controller.abort()
  }, [enabled, trustedKey])

  const remoteOllamaModels = enabled && trustedKey && listing.key === trustedKey ? listing.models : noModels
  // What the paired Macs share right now, for the "Mac went away" check
  // (modelAvailabilityError). Only where an on-device model can be offered
  // instead (iPhone/iPad) — undefined on desktop and read-mostly hosts.
  const pairedOllamaDevices = enabled ? pairedOllamaDeviceRows(peers, pairedDevices) : []
  const pairedMacModels = enabled && platformCapabilities().localInference ? remoteOllamaModels : undefined
  return { remoteOllamaModels, pairedMacModels, pairedOllamaDevices }
}
