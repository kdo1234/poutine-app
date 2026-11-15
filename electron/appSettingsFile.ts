/**
 * Main's app settings files in userData: `settings.json` (durable app settings) and
 * `session-state.json` (window sessions and other volatile state), read and written only here
 * (STORE-4, STORE-3). They are not vault data and not in git, so a torn or lost write here is
 * lost for good; every rule below is about never losing them silently:
 *
 * - One in-memory copy is authoritative once loaded. Reads return it; every write (a queued
 *   `update`, the immediate `writeSync` a window close or quit uses) changes it first and then
 *   puts the latest copy on disk in one synchronous step, so neither can undo the other.
 * - A write goes to a temp file beside the target (fsync'd), and only a complete file is renamed
 *   over it, so the file always holds a whole old or new copy. The copy it replaces is kept as
 *   `<name>.previous` (a hard link, else a copy), only when it was a readable one.
 * - A file that does not parse is never silently replaced: its bytes are first kept beside it as
 *   `<name>.unreadable-<time>` and the event is logged; the settings then come from
 *   `<name>.previous` when that parses, else start empty. When the bytes cannot be kept, the file
 *   fails closed: it is never written this session (writes reject; nothing is lost on disk).
 *
 * - `settings.json` carries `format: poutine.appSettings.v1` (IN10). A file of another format is
 *   left untouched: this session starts with defaults in memory and never writes it. A file
 *   without the key is refused, never read as this format (S28; no compatibility
 *   path): its bytes are kept beside it as `<name>.no-format-<time>`, the settings start from
 *   defaults and a fresh current-format file is written over it at once (no `.previous` of it).
 *   When its bytes cannot be kept, the file fails closed like an unreadable one.
 *
 * Plain Node, no platform tool (PORT-1): rename over a file main alone holds open, hard links
 * and fsync work on every desktop platform.
 */
import { constants, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withMapEntries, type AppSettingsEntriesChange } from '../src/platform/appSettingsChange'
import type { AppSettingsRecovery } from '../src/domain/appSettingsRecovery'
import { atomicTempWriterPid, copyPathSync, hardLinkSync, removePathIfPresentSync, writeFileAtomicSync } from './atomicWrite'
import { pidAlive } from './processStartTime'
import { scalarText } from '../src/domain/scalarText'
import { errnoCode } from '../src/domain/errors'
import { isRecord } from '../src/domain/unknownText'
import { serialChain } from '../src/domain/keyedSerial'
import { nowDate } from '../src/domain/dateKeys'

type Settings = Record<string, unknown>
type Log = (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void

/** The format `settings.json` is written in (IN10). */
export const appSettingsFormat = 'poutine.appSettings.v1'

/** The parsed object of a settings file's text, or null when it is not a JSON object. */
function parseSettingsText(text: string): Settings | null {
  try {
    const parsed = JSON.parse(text) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    // best-effort: malformed settings text is recovered and logged by the loader
    return null
  }
}

/** Temp-then-rename, fsync'd, mode 0600: the target holds the whole old or the whole new text. */
function writeFileAtomicallySync(path: string, text: string) {
  writeFileAtomicSync(path, text, { mode: 0o600 })
}

/** Keeps the file about to be replaced as `<path>.previous` (only a readable one). */
function keepPreviousSync(path: string, log: Log) {
  const previous = `${path}.previous`
  try {
    removePathIfPresentSync(previous)
    try {
      hardLinkSync(path, previous)
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return
      copyPathSync(path, previous)
    }
  } catch (error) {
    log('warn', 'app_settings.previous_copy_failed', { file: basename(path), code: errnoCode(error) ?? 'unknown' })
  }
}

/** Removes the atomic-write temp files a killed writer left beside `path` (never one of a live process). */
function removeStaleTempFilesSync(path: string, isAlive: (pid: number) => boolean) {
  let names: string[]
  try {
    names = readdirSync(dirname(path))
  } catch {
    // best-effort: a settings directory that cannot be listed has no stale temp file to remove
    return
  }
  for (const name of names) {
    const pid = atomicTempWriterPid(name)
    if (!pid || pid === process.pid || isAlive(pid)) continue
    removePathIfPresentSync(join(dirname(path), name))
  }
}

type DurableSettingsFileOptions = {
  path: () => string
  sanitize: (value: Settings) => Settings
  log: Log
  now?: () => Date
  isAlive?: (pid: number) => boolean
  /** The file's `format` key (IN10): another value leaves the file untouched for the session;
   *  a file without the key is kept aside and replaced by a fresh one. */
  format?: string
}

/** One settings file: its authoritative in-memory copy and its durable writes. */
class DurableSettingsFile {
  private value: Settings | null = null
  /** The path `value` was loaded from: a copy belongs to one file (main moves userData to a run's profile at startup). */
  private loadedPath: string | null = null
  private version = 0
  private written = 0
  /** The file on disk is a readable copy (or one we wrote): it may become `.previous`. */
  private diskReadable = false
  /** Why this file is never written this session (its unreadable bytes could not be kept). */
  private blockedReason: string | null = null
  /** How the last load came through (ST3): shown once in Settings. */
  private recoveryValue: AppSettingsRecovery = { state: 'none' }
  /** The load refused a file without the format key: a fresh file is written right after it. */
  private replaceOnLoad = false
  private readonly options: DurableSettingsFileOptions

  constructor(options: DurableSettingsFileOptions) {
    this.options = options
  }

  get blocked(): string | null {
    return this.blockedReason
  }

  /** How this file came through its load (ST3); `blocked` whenever it is not written this session. */
  get recovery(): AppSettingsRecovery {
    this.current()
    if (this.blockedReason) return { state: 'blocked', file: basename(this.options.path()), reason: this.blockedReason }
    return this.recoveryValue
  }

  /** The current copy, loading it from disk the first time (sync: callers mid-close need it). */
  current(): Settings {
    const path = this.options.path()
    if (this.value === null || this.loadedPath !== path) {
      // Another file (the profile's userData was set after an early read): its own copy and state.
      this.version = 0
      this.written = 0
      this.diskReadable = false
      this.blockedReason = null
      this.recoveryValue = { state: 'none' }
      this.loadedPath = path
      this.replaceOnLoad = false
      this.value = this.load()
      if (this.replaceOnLoad) this.writeFreshSync()
    }
    return this.value
  }

  private load(): Settings {
    const path = this.options.path()
    removeStaleTempFilesSync(path, this.options.isAlive ?? pidAlive)
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return {}
      // A file that exists but can't be read: nothing is written over it this session.
      this.blockedReason = `The app settings file could not be read (${errnoCode(error) ?? 'unknown'}).`
      this.options.log('error', 'app_settings.read_failed', { file: basename(path), code: errnoCode(error) ?? 'unknown' })
      return {}
    }
    const parsed = parseSettingsText(text)
    if (parsed) return this.loadParsed(path, parsed)
    return this.recoverUnreadable(path)
  }

  /** A readable file: its settings, or defaults (never writing it) when it has another format. */
  private loadParsed(path: string, parsed: Settings): Settings {
    const format = this.options.format
    if (!format) {
      this.diskReadable = true
      return this.options.sanitize(parsed)
    }
    const { format: found, ...settings } = parsed
    if (found === undefined) return this.replaceUnformatted(path)
    if (found !== format) {
      this.blockedReason = `The app settings file was saved by a different Poutine version (format ${formatText(found)}); it is left as it is and this session starts with defaults.`
      this.options.log('warn', 'app_settings.other_format', { file: basename(path), format: formatText(found) })
      return {}
    }
    this.diskReadable = true
    return this.options.sanitize(settings)
  }

  /** Copies the file's bytes beside it as `<name>.<tag>-<time>`; '' (and the file blocked) when they can't be. */
  private keepAside(path: string, tag: 'unreadable' | 'no-format', blockedReason: string): string {
    const stamp = (this.options.now?.() ?? nowDate()).toISOString().replace(/[:.]/gu, '-')
    const kept = `${path}.${tag}-${stamp}`
    const event = tag === 'unreadable' ? 'unreadable' : 'no_format'
    try {
      copyPathSync(path, kept, constants.COPYFILE_EXCL)
      this.options.log('error', `app_settings.${event}_kept`, { file: basename(path), keptAs: basename(kept) })
      return basename(kept)
    } catch (error) {
      this.blockedReason = blockedReason
      this.options.log('error', `app_settings.${event}_not_kept`, { file: basename(path), code: errnoCode(error) ?? 'unknown' })
      return ''
    }
  }

  /** A file without the format key is never read: kept aside, then replaced by a fresh file. */
  private replaceUnformatted(path: string): Settings {
    const keptAs = this.keepAside(path, 'no-format', 'The app settings file has no format key and could not be kept aside; it is not written this session.')
    if (!keptAs) return {}
    this.recoveryValue = { state: 'replaced_unformatted', file: basename(path), keptAs }
    this.replaceOnLoad = true
    return {}
  }

  /** Writes the fresh current-format file a refused load asked for (a failure is retried by the next write). */
  private writeFreshSync() {
    this.version += 1
    try {
      this.writeLatestSync()
      this.options.log('warn', 'app_settings.replaced_unformatted', { file: basename(this.options.path()) })
    } catch (error) {
      this.options.log('error', 'app_settings.replace_failed', { file: basename(this.options.path()), code: errnoCode(error) ?? 'unknown' })
    }
  }

  /** Keeps the unreadable bytes beside the file, then starts from `.previous` (or empty). */
  private recoverUnreadable(path: string): Settings {
    const keptAs = this.keepAside(path, 'unreadable', 'The app settings file is unreadable and could not be kept aside; it is not written this session.')
    let previousText: string | null
    try {
      previousText = readFileSync(`${path}.previous`, 'utf8')
    } catch {
      previousText = null
    }
    const previous = previousText === null ? null : parseSettingsText(previousText)
    if (previous) {
      this.options.log('warn', 'app_settings.recovered_from_previous', { file: basename(path) })
      this.recoveryValue = { state: 'recovered_from_previous', file: basename(path), keptAs }
      return this.options.sanitize(previous)
    }
    this.options.log('warn', 'app_settings.started_empty', { file: basename(path) })
    this.recoveryValue = { state: 'started_empty', file: basename(path), keptAs }
    return {}
  }

  private assertWritable() {
    if (this.blockedReason) throw new Error(this.blockedReason)
  }

  /** Replaces the in-memory copy (the caller then writes it). Throws when the file is blocked. */
  set(next: Settings) {
    this.current()
    this.assertWritable()
    this.value = next
    this.version += 1
  }

  private writeLatestSync() {
    const path = this.options.path()
    const target = this.version
    if (this.diskReadable) keepPreviousSync(path, this.options.log)
    const value = this.options.format ? { format: this.options.format, ...this.value } : this.value ?? {}
    writeFileAtomicallySync(path, `${JSON.stringify(value, null, 2)}\n`)
    this.diskReadable = true
    this.written = Math.max(this.written, target)
  }

  /**
   * Puts the latest copy on disk when it is newer than the disk's. One synchronous
   * temp-then-rename: no other write (a window close's, a queued update's) can land between
   * building the text and renaming it in, so the disk never ends on an older copy than memory.
   */
  write() {
    if (this.written >= this.version) return
    this.assertWritable()
    this.writeLatestSync()
  }
}

type AppSettingsWrite = {
  nextSettings: Settings
  nextSessionState: Settings
  settingsChanged: boolean
  shouldWriteSessionState: boolean
}

export type AppSettingsStoreDeps = {
  settingsPath: () => string
  sessionStatePath: () => string
  sanitizeSettings: (value: Settings) => Settings
  sanitizeSessionState: (value: Settings) => Settings
  /** The one settings view callers read: durable settings with the session state over them. */
  merge: (settings: Settings, sessionState: Settings) => Settings
  /** A patch split over the two files (main's `prepareAppSettingsWrite`). */
  prepare: (settings: Settings, sessionState: Settings, patch: Settings) => AppSettingsWrite
  /** After `settings.json` changed (main: a vault that left the registry loses its index rows). */
  onSettingsChanged?: (before: Settings, after: Settings) => void
  /** After any update changed top-level keys of the view (main: the `app:settingsChanged` broadcast, ST1). */
  onKeysChanged?: (keys: string[], after: Settings) => void
  log: Log
  now?: () => Date
}

/**
 * `settings.json` and `session-state.json` behind one serial update queue. `update` runs its
 * updater on the current view, in order with every other update; `writeSync` (a window close,
 * quit, the startup vault) applies a patch at once, on the same in-memory copies.
 */
/** The top-level keys whose values differ between two settings views. */
function changedKeys(before: Settings, after: Settings): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !isDeepStrictEqual(before[key], after[key]))
}

/** A settings file's format value as text: a string or number as written, anything else as JSON (never "[object Object]"). */
function formatText(value: unknown): string {
  return scalarText(value) || JSON.stringify(value)
}

export function createAppSettingsStore(deps: AppSettingsStoreDeps) {
  const settings = new DurableSettingsFile({ path: deps.settingsPath, sanitize: deps.sanitizeSettings, log: deps.log, now: deps.now, format: appSettingsFormat })
  const sessionState = new DurableSettingsFile({ path: deps.sessionStatePath, sanitize: deps.sanitizeSessionState, log: deps.log, now: deps.now })
  const queue = serialChain()

  // A copy each time: a caller that changes what it read never changes the authoritative copy.
  const view = () => structuredClone(deps.merge(settings.current(), sessionState.current()))

  function apply(patch: Settings) {
    const before = view()
    const next = deps.prepare(settings.current(), sessionState.current(), patch)
    // Nothing changes in memory unless every file it changes can be written (fail closed).
    if (next.settingsChanged && settings.blocked) throw new Error(settings.blocked)
    if (next.shouldWriteSessionState && sessionState.blocked) throw new Error(sessionState.blocked)
    if (next.settingsChanged) settings.set(next.nextSettings)
    if (next.shouldWriteSessionState) sessionState.set(next.nextSessionState)
    settings.write()
    sessionState.write()
    const after = view()
    if (next.settingsChanged) deps.onSettingsChanged?.(before, after)
    const keys = changedKeys(before, after)
    if (keys.length > 0) deps.onKeysChanged?.(keys, after)
  }

  function update(updater: (current: Settings) => Settings): Promise<{ ok: true }> {
    return queue.run(() => {
      apply(updater(view()))
      return { ok: true as const }
    })
  }

  /** How the settings files came through this launch (ST3): the first one that did not load as it was. */
  const recovery = (): AppSettingsRecovery => [settings.recovery, sessionState.recovery].find((entry) => entry.state !== 'none') ?? { state: 'none' }
  let recoveryReported = false

  return {
    async read(): Promise<Settings> {
      await queue.settled()
      return view()
    },
    readSync: view,
    update,
    /**
     * Set and remove entries of the map setting `key`, inside the queue on the current map: two
     * windows that each change their own entries both keep theirs (ST1).
     */
    updateEntries(key: string, change: AppSettingsEntriesChange): Promise<{ ok: true }> {
      return update((current) => ({ [key]: withMapEntries(current[key], change) }))
    },
    writeSync(patch: Settings) {
      apply(patch)
    },
    /** Why a settings file is not written this session, or null. */
    blocked: () => settings.blocked ?? sessionState.blocked,
    recovery,
    /**
     * The recovery for a window to tell the user about: a repair once per launch (the first window
     * that asks shows it; a window opened or reloaded later does not), a blocked file every time.
     */
    recoveryToReport: (): AppSettingsRecovery => {
      const current = recovery()
      if (current.state === 'none' || current.state === 'blocked') return current
      if (recoveryReported) return { state: 'none' }
      recoveryReported = true
      return current
    },
  }
}
