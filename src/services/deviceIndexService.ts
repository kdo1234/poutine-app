import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { DeviceIndexVaultReady } from '../platform/vaultPlatformTypes'
import { connectServicePortTransport, createServicePortTransport, type ServicePortTransport } from './readModel/client/servicePortTransport'
import { errorMessage } from '../domain/errors.ts'
import { logRuntimeError } from './logger'

/**
 * The window's side of the device index (READ-6): every platform's index is one SQLite file
 * for every vault, written only by its one owner from what changed (the queue's writes, a
 * sync's report, a vault-open catch-up) — the desktop's index service (Electron main tells
 * it), the iOS app's `DeviceIndexOwner` (native, in the app process), and in tests and the
 * browser harness the same TypeScript service in-process or behind the dev server. The window
 * indexes nothing: it reads the index through its read-model client's transport
 * (src/services/readModel/client/servicePortTransport.ts, over the desktop's MessagePort or the
 * scheme fetch port of schemeFetchTransport.ts) and waits on it here:
 * - `deviceIndexVaultReady`: the boot waits until its vault is built and caught up (or learns
 *   the folder is a copy of another folder's vault);
 * - `holdReadsUntilVaultReady`: the window switches a vault to a new id (an unstamped vault
 *   given its durable id, a copy given its own): its reads under the new id wait until the
 *   owner has re-keyed the vault and can answer them;
 * - `awaitDeviceIndexWrites`: read-your-writes — every write the vault's queue reported so far
 *   is indexed and its change broadcast has reached this window's client.
 */

type DeviceIndexPlatform = PlatformApi & Required<Pick<PlatformApi, 'indexServiceVaultReady' | 'indexServiceIndexed'>>

export function deviceIndexPlatform(api: PlatformApi | null | undefined = platformApi()): DeviceIndexPlatform | null {
  return api
    && (typeof api.connectIndexService === 'function' || typeof api.openIndexServicePort === 'function')
    && typeof api.indexServiceVaultReady === 'function'
    && typeof api.indexServiceIndexed === 'function'
    ? api
    : null
}

let active: { platform: DeviceIndexPlatform; transport: ServicePortTransport } | null = null

/**
 * The page's one transport into the device index (its read-model client's), created and
 * connected on first use; null on a platform without one (no vault can be read there). It
 * lives as long as the page and its platform: the owner releases the page's port or scheme
 * client when the page goes (reload, navigation, crash, close). Another platform object (a
 * test installing a new one) gets a transport of its own.
 */
export function deviceIndexTransport(api: PlatformApi | null | undefined = platformApi()): ServicePortTransport | null {
  const platform = deviceIndexPlatform(api)
  if (active && (!platform || active.platform === platform)) return active.transport
  if (!platform || typeof window === 'undefined') return null
  active?.transport.dispose()
  const transport = createServicePortTransport()
  active = { platform, transport }
  if (platform.openIndexServicePort) transport.attachPort(platform.openIndexServicePort())
  else if (platform.connectIndexService) connectServicePortTransport(transport, () => platform.connectIndexService?.() ?? Promise.resolve(null))
  return transport
}

/** Tests: forgets the page's transport (disposing it). */
export function resetDeviceIndexTransportForTests() {
  active?.transport.dispose()
  active = null
}

/**
 * Waits until the owner has the vault at `root` built and caught up (its reads are served).
 * `afterWrites`: the writes the vault's queue reported so far are indexed first, so a vault
 * whose identity the window just wrote (a stamped or a new durable id) answers under that id —
 * the owner re-keys it on the settings change before it answers.
 */
export async function deviceIndexVaultReady(root: string, api: PlatformApi | null | undefined = platformApi(), options: { afterWrites?: boolean } = {}): Promise<DeviceIndexVaultReady> {
  const platform = deviceIndexPlatform(api)
  if (!platform) return { ok: false, code: 'not-a-vault', message: 'This platform has no device index.' }
  try {
    if (options.afterWrites) await platform.indexServiceIndexed(root).catch((error: unknown) => { logRuntimeError('index.writes_indexed_failed', error); return null })
    return await platform.indexServiceVaultReady(root)
  } catch (error) {
    return { ok: false, code: 'failed', message: errorMessage(error) }
  }
}

/**
 * The window is about to read the vault at `root` under `vaultId`, an id it just wrote (an
 * unstamped vault given its durable id, a copy given its own): the page's reads of `vaultId`
 * wait until the owner has re-keyed the vault (it retires the old id) and can answer them, so
 * the switch shows no `unavailable` and no empty list (READ-5). Call it before the scope
 * switches. Resolves with the owner's answer.
 */
export function holdReadsUntilVaultReady(root: string, vaultId: string, api: PlatformApi | null | undefined = platformApi()): Promise<DeviceIndexVaultReady> {
  const ready = deviceIndexVaultReady(root, api, { afterWrites: true })
  deviceIndexTransport(api)?.holdVault(vaultId, ready)
  return ready
}

/**
 * Read-your-writes: resolves once every write the vault's queue reported so far is indexed and
 * this window's client has seen the change broadcast for it (so a read made next answers with
 * it). Never rejects; resolves false when the owner could not say the writes are indexed (it
 * failed, or does not index the vault) or the broadcast did not arrive in time: what is read next may not hold them, so nothing that
 * depends on the index holding them (an image cleanup's reference check) may run.
 */
export async function awaitDeviceIndexWrites(root: string, api: PlatformApi | null | undefined = platformApi()): Promise<boolean> {
  const platform = deviceIndexPlatform(api)
  if (!platform) return true
  // A client that connects only now holds no answer older than the write and gets no broadcast
  // of it (it was sent before the client subscribed): its next read already answers with it.
  const connected = active?.platform === platform ? active.transport : null
  const indexed = await platform.indexServiceIndexed(root).catch((error: unknown) => { logRuntimeError('index.await_writes_failed', error); return null })
  if (!indexed) return false
  // `changed`: what the batch that made the vault's current version changed (an empty commit
  // batch after a save does not replace it, electron/indexServiceHost.ts).
  if (indexed.changed === 0 || !connected) return true
  // The broadcast not arriving in time (the wait timed out) is not confirmation either.
  return await connected.awaitIndexVersion(indexed.vaultId, indexed.indexVersion)
}
