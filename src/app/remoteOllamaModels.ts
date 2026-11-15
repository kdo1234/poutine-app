/**
 * A paired Mac's Ollama on iPhone/iPad (decision 8: secured LAN Ollama).
 *
 * A paired Mac that shares its Ollama says so in its signed sync heads; the native engine
 * surfaces that as a `peer_ollama` sync event (`device.ollamaShared`). Nothing about
 * Ollama is advertised over Bonjour. This module folds those events into the set of
 * sharing peers, gates them on the paired-device trust store (only paired, non-revoked
 * devices), and lists their models as ModelConfig entries whose base URL names the device
 * (`poutine-paired-ollama://<deviceId>`, src/domain/pairedOllama.ts).
 *
 * Every request to such a model travels over the LAN sync link, sealed under the pairing
 * keys, to the Mac's own Ollama on 127.0.0.1 (src/services/pairedOllamaRelay.ts). The
 * vault stays on this device, but a local-model prompt (which carries the chat's vault
 * context) goes to the paired Mac over that encrypted link.
 */
import type { SyncEvent } from '../platform/syncBridgeTypes'
import type { ModelConfig } from '../domain/types'
import { pairedOllamaBaseUrl } from '../domain/pairedOllama'
import { listOllamaModels } from '../services/ai'
import { compareCodePoints } from '../domain/compareCodePoints'

export type RemoteOllamaPeer = { deviceId: string }

export type PairedDeviceSummary = { deviceId: string; isRevoked: boolean; deviceName?: string }

/**
 * Fold a LAN sync event into the sharing-peer map. Returns the same reference when nothing
 * changed so React state updates stay cheap.
 */
export function applyRemoteOllamaSyncEvent(
  peers: Record<string, RemoteOllamaPeer>,
  event: SyncEvent,
): Record<string, RemoteOllamaPeer> {
  const deviceId = event.device?.id
  if (!deviceId) return peers
  if (event.kind === 'peer_ollama' && event.device?.ollamaShared === true) {
    return peers[deviceId] ? peers : { ...peers, [deviceId]: { deviceId } }
  }
  // The Mac stopped sharing, or left the network: withdraw until its next signed heads.
  if ((event.kind === 'peer_ollama' || event.kind === 'device_lost') && peers[deviceId]) {
    const rest = { ...peers }
    delete rest[deviceId]
    return rest
  }
  return peers
}

/**
 * Trust gate: only peers in the paired-device trust store (and not revoked)
 * may serve inference. Sorted for stable picker ordering.
 */
export function pairedRemoteOllamaPeers(
  peers: Record<string, RemoteOllamaPeer>,
  pairedDevices: PairedDeviceSummary[],
): RemoteOllamaPeer[] {
  const trusted = new Set(pairedDevices.filter((device) => !device.isRevoked).map((device) => device.deviceId))
  return Object.values(peers)
    .filter((peer) => trusted.has(peer.deviceId))
    .sort((a, b) => compareCodePoints(a.deviceId, b.deviceId))
}

/** One trusted paired device in Settings, with whether it shares its Ollama now. */
export type PairedOllamaDeviceRow = { deviceId: string; name: string; sharing: boolean }

/** The paired, non-revoked devices (sorted by name, then id) and whether each shares its Ollama. */
export function pairedOllamaDeviceRows(peers: Record<string, RemoteOllamaPeer>, pairedDevices: PairedDeviceSummary[]): PairedOllamaDeviceRow[] {
  return pairedDevices
    .filter((device) => !device.isRevoked)
    .map((device) => ({ deviceId: device.deviceId, name: device.deviceName?.trim() || 'Paired device', sharing: Boolean(peers[device.deviceId]) }))
    .sort((a, b) => compareCodePoints(a.name, b.name) || compareCodePoints(a.deviceId, b.deviceId))
}

/**
 * List the models installed on the given paired peers' shared Ollama as selectable
 * ModelConfig entries (provider 'ollama' + the peer's relay base URL — the existing Ollama
 * request path sends it through the relay). Peers that fail to answer are skipped
 * silently: LAN peers come and go.
 */
export async function listRemoteOllamaModels(
  peers: RemoteOllamaPeer[],
  signal?: AbortSignal,
): Promise<ModelConfig[]> {
  const byKey = new Map<string, ModelConfig>()
  const baseUrls = [...new Set(peers.map((peer) => pairedOllamaBaseUrl(peer.deviceId)))]
  const inventories = await Promise.allSettled(baseUrls.map((baseUrl) => listOllamaModels(baseUrl, signal)))
  inventories.forEach((result, index) => {
    if (result.status !== 'fulfilled') return
    for (const installed of result.value.installed) {
      const config: ModelConfig = { provider: 'ollama', model: installed.name, baseUrl: baseUrls[index] }
      byKey.set(`${config.model}@${config.baseUrl}`, config)
    }
  })
  return [...byKey.values()]
}
