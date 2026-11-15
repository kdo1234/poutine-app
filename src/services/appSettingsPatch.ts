import { mayWriteSetting, SettingWriteRefused } from '../domain/settings/settingPatch'
import { settingsTable } from '../domain/settings/settingsTable'
import type { AppSettingsChange, AppSettingsEntriesChange } from '../platform/appSettingsChange'
import { platformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { stableJsonValue } from '../domain/stableJson'

/**
 * The settings patch owner (ST1, concern `settings-patch-owner`). Every renderer settings write
 * goes through here, so each one names only the keys it changed:
 * - a top-level key is sent alone ({@link writeAppSettingsPatch}), never a whole snapshot;
 * - one entry of a map setting (remote sync per vault, consent per vault, ...) is set or removed
 *   on the current map inside main's settings queue ({@link writeAppSettingsEntry}), never a map
 *   this window read earlier;
 * - every window hears what changed ({@link subscribeAppSettingsChanged}) and applies it.
 */

/** Anything that writes app settings: the platform API, or a store injected for tests. */
/** Core methods are required on a PlatformApi. A store may still hand back a bag whose methods are missing until the bridge exists. */
export type AppSettingsWriter = Partial<Pick<PlatformApi, 'writeAppSettings' | 'writeAppSettingsEntries'>>

const writeFailureListeners = new Set<(error: unknown) => void>()

/**
 * Every refused settings write (ST3: main's file is blocked this session, or the write failed):
 * the notify owner turns it into the "Settings can't be saved" notice. Returns the unsubscribe.
 */
export function subscribeAppSettingsWriteFailures(listener: (error: unknown) => void): () => void {
  writeFailureListeners.add(listener)
  return () => { writeFailureListeners.delete(listener) }
}

async function reportingFailures(write: () => Promise<unknown> | undefined) {
  try {
    await write()
  } catch (error) {
    for (const listener of writeFailureListeners) listener(error)
    throw error
  }
}

/** A renderer write of a table key whose writer is not the renderer is a bug (SEC-1). Keys the table does not know yet pass through. Thrown before a failure is reported. */
function refuseRendererWrite(key: string): void {
  if (!settingsTable.settings[key] || mayWriteSetting(key, 'renderer')) return
  const refused = new SettingWriteRefused(`"${key}" is not written by the renderer.`)
  if (refused.code !== 'setting-write-refused') throw new Error(refused.message)
  throw refused
}

/** Writes the top-level keys of `patch` (nothing when it is empty). A failure is reported (ST3) and rethrown. */
export async function writeAppSettingsPatch(patch: Record<string, unknown>, writer: AppSettingsWriter | null | undefined = platformApi()): Promise<void> {
  for (const key of Object.keys(patch)) refuseRendererWrite(key)
  if (Object.keys(patch).length === 0) return
  await reportingFailures(() => writer?.writeAppSettings?.(patch))
}

/** Sets, removes and adds to entries of the map setting `key` on the current map. A failure is reported (ST3) and rethrown. */
export async function updateAppSettingsEntries(key: string, change: AppSettingsEntriesChange, writer: AppSettingsWriter | null | undefined = platformApi()): Promise<void> {
  refuseRendererWrite(key)
  if (!change.set && !change.remove?.length && !Object.keys(change.add ?? {}).length) return
  await reportingFailures(() => writer?.writeAppSettingsEntries?.(key, change))
}

/** reportingFailures already sent this to the settings notice (ST3). The queue form only stops the rejection. */
function settleReportedSettingsWrite(_error: unknown): void {
  return undefined
}

/**
 * Fire-and-forget forms for callers that do not wait (ST3: no renderer settings write is a bare
 * `void`): the owner reports a failure to the settings notice and nothing escapes as a rejection.
 */
export function queueAppSettingsPatch(patch: Record<string, unknown>, writer: AppSettingsWriter | null | undefined = platformApi()): void {
  writeAppSettingsPatch(patch, writer).catch(settleReportedSettingsWrite)
}

export function queueAppSettingsEntries(key: string, change: AppSettingsEntriesChange, writer: AppSettingsWriter | null | undefined = platformApi()): void {
  updateAppSettingsEntries(key, change, writer).catch(settleReportedSettingsWrite)
}

/** Sets one entry of the map setting `key`, or removes it when `value` is undefined. */
export function writeAppSettingsEntry(key: string, entry: string, value: unknown, writer: AppSettingsWriter | null | undefined = platformApi()): Promise<void> {
  return updateAppSettingsEntries(key, value === undefined ? { remove: [entry] } : { set: { [entry]: value } }, writer)
}

/** Calls `listener` with every settings change any window (or main) makes; returns the unsubscribe. */
export function subscribeAppSettingsChanged(listener: (change: AppSettingsChange) => void, source: Pick<PlatformApi, 'onAppSettingsChanged'> | null | undefined = platformApi()): () => void {
  return source?.onAppSettingsChanged?.(listener) ?? (() => undefined)
}

/**
 * What one window last wrote or heard per settings key, so it sends only the keys its user
 * changed: a value it read at boot or applied from another window's broadcast is never sent back.
 */
export function createAppSettingsPatchTracker() {
  const known = new Map<string, string>()
  return {
    /** The entries of `values` that differ from what this window knows; they are now known. */
    changed(values: Record<string, unknown>): Record<string, unknown> {
      const patch: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(values)) {
        const text = stableJsonValue(value)
        if (known.get(key) === text) continue
        known.set(key, text)
        patch[key] = value
      }
      return patch
    },
    /** Values read at boot or applied from a broadcast: known, so they are not echoed back. */
    remember(values: Record<string, unknown>) {
      for (const [key, value] of Object.entries(values)) known.set(key, stableJsonValue(value))
    },
  }
}

export type AppSettingsPatchTracker = ReturnType<typeof createAppSettingsPatchTracker>

/** The entries change that turns map `before` into map `after`: new or changed entries set, missing ones removed. */
export function mapEntriesChange(before: Record<string, unknown>, after: Record<string, unknown>): AppSettingsEntriesChange {
  const set = Object.fromEntries(Object.entries(after).filter(([entry, value]) => !(entry in before) || stableJsonValue(before[entry]) !== stableJsonValue(value)))
  const remove = Object.keys(before).filter((entry) => !(entry in after))
  return { ...(Object.keys(set).length > 0 ? { set } : {}), ...(remove.length > 0 ? { remove } : {}) }
}
