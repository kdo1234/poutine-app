import { createChangeSignal } from '../domain/externalStore'
import { readSetting } from '../domain/settings/readSetting'
import { lanDeviceIdentityStore, subscribeLanSyncEvents } from './lanSyncAdapter'
import { mapEntriesChange, updateAppSettingsEntries } from '../services/appSettingsPatch'
import { createDebouncedSave } from './pendingSaves'
import { logRuntimeError } from '../services/logger'
import { nowDate } from '../domain/dateKeys'

/**
 * App-lifetime, disk-backed record of when each peer was last seen on the
 * network (deviceId → ISO timestamp).
 *
 * Reachability and the live "last seen" label are derived purely from the
 * in-memory event log, which is empty on a fresh process — so after an app
 * restart every paired row showed "last seen never" until a new discovery
 * event arrived. This store persists the last-seen time to app settings and
 * seeds it back on launch, so the row shows the real last-seen even before the
 * browser has re-resolved the peer. Reachability itself stays live (honest):
 * this store only feeds the "last seen" column, never the reachable flag.
 */

/** Event kinds that prove a peer was actually present on the network or at the
 *  transport. A successful sync counts too; a failed/conflict one does not. */
const PRESENCE_KINDS = new Set<string>([
  'device_found',
  'sync_peer_found',
  'sync_peer_connected',
  'heads',
  'paired',
  'sync_complete',
])

const PERSIST_DEBOUNCE_MS = 4000

let lastSeen: Record<string, string> = {}
/** The map as this window last wrote or read it: a flush sends only the entries changed since (ST1). */
let persisted: Record<string, string> = {}
let started = false
const changes = createChangeSignal()

function notify() {
  changes.notify()
}

async function flush() {
  const before = persisted
  try {
    const change = mapEntriesChange(persisted, lastSeen)
    persisted = lastSeen
    await updateAppSettingsEntries('lanPeerLastSeen', change, lanDeviceIdentityStore())
  } catch (error) {
    // A failed write is a real error: logged, and the entries stay unwritten so the next flush sends them again.
    persisted = before
    logRuntimeError('lan_peer_last_seen.persist_failed', error)
  }
}

/** The debounced write (pendingSaves.ts): quit and a vault switch write it at once. */
const persist = createDebouncedSave(PERSIST_DEBOUNCE_MS, flush, { keepFirstDeadline: true })

async function loadPersisted() {
  try {
    const settings = await lanDeviceIdentityStore().readAppSettings?.()
    const restored = { ...readSetting(settings, 'lanPeerLastSeen') }
    // Live events recorded since start are newer, so they win over the disk copy.
    persisted = { ...restored, ...persisted }
    lastSeen = { ...restored, ...lastSeen }
    notify()
  } catch {
    // best-effort: a missing last-seen cache starts empty
  }
}

function record(deviceId: string, iso: string) {
  if (!deviceId) return
  const previous = lastSeen[deviceId]
  // ISO-8601 UTC strings sort lexically by time, so keep the newest.
  if (previous && previous >= iso) return
  lastSeen = { ...lastSeen, [deviceId]: iso }
  notify()
  persist.schedule()
}

function ensureStarted() {
  if (started) return
  started = true
  void loadPersisted()
  try {
    subscribeLanSyncEvents((event) => {
      const id = event.device?.id
      if (!id || !PRESENCE_KINDS.has(event.kind)) return
      if (event.kind === 'sync_complete' && event.status && event.status !== 'success') return
      // Native events don't carry receivedAt (the in-memory log stamps it) — fall
      // back to now, which is correct for a live event.
      const stamped = event as { receivedAt?: string }
      const iso = (typeof stamped.receivedAt === 'string' && stamped.receivedAt) || nowDate().toISOString()
      record(id, iso)
    })
  } catch {
    // best-effort: a platform without a LAN bridge has no peer times
  }
}

/** Start the store so it persists last-seen even if the Sync panel never opens. */
export function startLanPeerLastSeenStore() {
  ensureStarted()
}

export function getLanPeerLastSeenSnapshot(): Record<string, string> {
  ensureStarted()
  return lastSeen
}

export function subscribeLanPeerLastSeen(listener: () => void): () => void {
  ensureStarted()
  return changes.subscribe(listener)
}

/** Test-only reset of module state. */
export function __resetLanPeerLastSeenStoreForTests() {
  lastSeen = {}
  persisted = {}
  started = false
  persist.cancel()
  changes.clear()
}
