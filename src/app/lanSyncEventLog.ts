import { createChangeSignal } from '../domain/externalStore'
import { readSetting } from '../domain/settings/readSetting'
import { subscribeLanSyncEvents, lanDeviceIdentityStore } from './lanSyncAdapter'
import { createDebouncedSave } from './pendingSaves'
import { logRuntimeError } from '../services/logger'
import { randomIdText } from '../domain/ids'
import { mapEntriesChange, updateAppSettingsEntries, queueAppSettingsPatch } from '../services/appSettingsPatch'
import {
  LAN_SYNC_EVENT_LIMIT,
  isDuplicateDiscoveryOrReachabilityEvent,
  mergeDuplicateDiscoveryOrReachabilityEvent,
  isFeedVisibleSyncEvent,
} from './lanSyncStateMachine'
import { compareCodePoints } from '../domain/compareCodePoints'
import { nowDate } from '../domain/dateKeys'

/** Debounce disk writes — events can arrive in bursts during a sync. */
const PERSIST_DEBOUNCE_MS = 3_000
/** App-settings key the event log is persisted under. */
const PERSIST_KEY = 'lanSyncEvents'

/**
 * Transient connectivity events that ASSERT a peer is present/connected right now
 * (connected/reachable status is derived from them). They must NOT be persisted:
 * connection status is live-only — restoring a stale `sync_peer_connected` from disk
 * would show a peer as "Connected"/"Reachable" after a restart when there is no live
 * connection at all. The durable feed history (syncs, pairings, errors, conflicts)
 * still persists; this status is re-derived from live events each session.
 */
const NON_PERSISTED_EVENT_KINDS: ReadonlySet<string> = new Set([
  'sync_peer_connected',
  'sync_peer_disconnected',
  'sync_peer_found',
  'device_found',
  'device_lost',
])

/**
 * App-lifetime, disk-backed store of LAN sync events.
 *
 * The LAN Sync panel is mounted/unmounted as the user switches tabs, so any
 * event state owned by `useLanSync` is destroyed (and its subscription torn
 * down) whenever a tab is opened over it. That made the event feed reset to
 * empty on every tab switch. This module keeps a single event log that
 * subscribes to the native event stream once for the lifetime of the app.
 *
 * It is ALSO persisted to app settings (debounced) and restored on launch —
 * same mechanism as {@link ./lanPeerLastSeenStore}. Without that, the feed was
 * wiped whenever the renderer reloaded (a full app/dev restart on desktop),
 * losing all history; mobile only appeared to keep it because its WebView
 * stays alive across a session.
 */

let events: TimestampedSyncEvent[] = []
/**
 * The persisted log (a map by `logId`) as this window last wrote or read it. A flush sends only the
 * entries this window added or dropped since, so two windows never overwrite each other's (ST1).
 */
let persisted: Record<string, TimestampedSyncEvent> = {}
let order = 0
const changes = createChangeSignal()
let started = false

function notify() {
  changes.notify()
}

async function flushPersist() {
  const before = persisted
  try {
    // Persist the durable feed history only — never the transient connectivity events
    // that drive live connected/reachable status (see NON_PERSISTED_EVENT_KINDS).
    const next = Object.fromEntries(events
      .filter((event) => !NON_PERSISTED_EVENT_KINDS.has(event.kind) && event.logId)
      .map((event) => [event.logId as string, event]))
    const change = mapEntriesChange(persisted, next)
    persisted = next
    await updateAppSettingsEntries(PERSIST_KEY, change, lanDeviceIdentityStore())
  } catch (error) {
    // A failed write is a real error: logged, and the entries stay unwritten so the next flush sends them again.
    persisted = before
    logRuntimeError('lan_sync_event_log.persist_failed', error)
  }
}

/** The debounced write (pendingSaves.ts): quit and a vault switch write it at once. */
const persist = createDebouncedSave(PERSIST_DEBOUNCE_MS, flushPersist, { keepFirstDeadline: true })

async function loadPersisted() {
  try {
    const settings = await lanDeviceIdentityStore().readAppSettings?.()
    const entries = Object.entries(readSetting(settings, 'lanSyncEvents')) as [string, TimestampedSyncEvent][]
    // Every window's entries, newest first; the ones past the cap leave the map with the next flush.
    persisted = { ...Object.fromEntries(entries), ...persisted }
    // An event this window already received live (another window stored it under the same id) is kept once.
    const live = new Set(events.map((event) => event.logId))
    const restored = entries.filter(([logId]) => !live.has(logId)).map(([logId, event]) => ({ ...event, logId }))
      .sort((left, right) => compareCodePoints(right.receivedAt ?? '', left.receivedAt ?? ''))
    // Live events recorded in the brief window before this resolves are newer, so
    // keep them ahead of the disk copy; cap to the limit.
    events = [...events, ...restored].slice(0, LAN_SYNC_EVENT_LIMIT)
    // Continue the order counter past the restored max so new events sort newest.
    order = Math.max(order, ...restored.map((e) => e.receivedOrder ?? 0))
    notify()
  } catch {
    // best-effort: a missing event log starts empty
  }
}

function pushEvent(event: SyncEvent) {
  // Drop RPC-response / internal-plumbing events (identity, conflicts list,
  // paired-devices list, flush-drafts request) — they carry no user-meaningful
  // activity and would otherwise render as the generic "Sync reported an event."
  if (!isFeedVisibleSyncEvent(event)) return
  order += 1
  const duplicate = events.find((candidate) => isDuplicateDiscoveryOrReachabilityEvent(candidate, event))
  const deduped = events.filter((candidate) => !isDuplicateDiscoveryOrReachabilityEvent(candidate, event))
  const merged = mergeDuplicateDiscoveryOrReachabilityEvent(duplicate, event)
  // Every window receives one host event under the same id and logs it under that key, so the
  // shared log keeps it once; a locally appended event has none and gets its own.
  const logId = typeof event.eventId === 'string' && event.eventId ? event.eventId : randomIdText(12)
  events = [{ ...merged, receivedAt: nowDate().toISOString(), receivedOrder: order, logId }, ...deduped].slice(0, LAN_SYNC_EVENT_LIMIT)
  notify()
  persist.schedule()
}

function ensureStarted() {
  if (started) return
  started = true
  void loadPersisted()
  try {
    subscribeLanSyncEvents((event) => pushEvent(event))
  } catch {
    // best-effort: a platform without a LAN bridge has no sync events
    // Platform without a LAN bridge (e.g. unit tests / web shell); the log
    // still works for locally-appended synthetic events.
  }
}

/** Append a synthetic (locally-originated) event, e.g. "Sync requested." */
export function appendLanSyncEventToLog(event: SyncEvent) {
  ensureStarted()
  pushEvent(event)
}

/** Clears the whole persisted log, every window's entries included. */
export function clearLanSyncEventLog() {
  events = []
  persisted = {}
  notify()
  persist.cancel()
  queueAppSettingsPatch({ [PERSIST_KEY]: {} }, lanDeviceIdentityStore())
}

export function getLanSyncEventLogSnapshot(): TimestampedSyncEvent[] {
  ensureStarted()
  return events
}

export function subscribeLanSyncEventLog(listener: () => void): () => void {
  ensureStarted()
  return changes.subscribe(listener)
}
