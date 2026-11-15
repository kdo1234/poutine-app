import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { inspectIntakeBytes, intakeSizeRejection } from '../src/domain/fileIntake'
import type { InboxImportFile } from '../src/domain/inboxImport'
import { genericBinaryMime } from '../src/domain/mediaTypes'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { removePathIfPresent, removeTree, removeTreeSync, renamePath } from './atomicWrite'
import { poutineElectronLogger } from './logger'
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { serialChain } from '../src/domain/keyedSerial'
import { errnoCode } from '../src/domain/errors'
import { nowMs } from '../src/domain/dateKeys'
import { escapeRegExp } from '../src/domain/regExpEscape'

/**
 * The share app group, after its team prefix. No team id is committed: mac/ShareExtension/Info.plist's
 * `PoutineAppGroupIdentifier` (and both entitlements) say `$(TeamIdentifierPrefix)` + this, filled from the builder's
 * team when the extension is built and signed (scripts/build-mac-share-extension.mjs, scripts/mac-sign.mjs).
 */
export const macShareAppGroupSuffix = 'com.poutine.desktop.share'
const appGroupInfoKey = 'PoutineAppGroupIdentifier'
const appGroupShape = new RegExp(`^[A-Z0-9]{10}\\.${escapeRegExp(macShareAppGroupSuffix)}$`, 'u')

/** The team-prefixed share app group an extension Info.plist names, or null (not filled: built with no team). */
export function macShareAppGroupFromInfoPlist(xml: string): string | null {
  const value = new RegExp(`<key>${appGroupInfoKey}</key>\\s*<string>([^<]*)</string>`, 'u').exec(xml)?.[1]?.trim() ?? ''
  return appGroupShape.test(value) ? value : null
}

/** The share app group of the built extension at `appexPath` (the packaged or the dev build), or null. */
export function readMacShareAppGroup(appexPath: string): string | null {
  const plist = appexPath ? join(appexPath, 'Contents', 'Info.plist') : ''
  return plist && existsSync(plist) ? macShareAppGroupFromInfoPlist(readFileSync(plist, 'utf8')) : null
}

export const macShareExtensionBundleId = 'com.poutine.desktop.share-extension'

/**
 * A share's manifest, `incoming/<share>.json`, written by mac/ShareExtension after its files
 * were staged into `incoming/<share>.files/<copy>/<name>` (SM3): the text, link and HTML, each
 * staged file, and every item the extension could not keep.
 */
export type MacSharePayload = {
  type?: string
  text?: unknown
  html?: unknown
  url?: unknown
  files?: unknown
  failures?: unknown
  capturedAt?: unknown
}

/** A staged file older than this with no manifest beside it is a share the extension never finished. */
const unfinishedShareAgeMs = 60 * 60 * 1000

export function macShareIncomingDirectory(appGroup: string, home = homedir()) {
  return join(home, 'Library', 'Group Containers', appGroup, 'incoming')
}

export function appCommandFromMacSharePayload(payload: MacSharePayload, files: readonly InboxImportFile[] = []): PoutineAppCommand | null {
  if (!isPayloadObject(payload)) return null
  const text = cleanString(payload.text)
  const html = cleanString(payload.html)
  const url = cleanString(payload.url)
  if (!text && !html && !url && files.length === 0) return null
  return {
    id: 'quickEntry.open',
    source: 'share',
    ...(text ? { text } : {}),
    ...(html ? { html } : {}),
    ...(url ? { url } : {}),
    ...(files.length > 0 ? { files: [...files] } : {}),
  }
}

function isPayloadObject(payload: unknown): payload is MacSharePayload {
  return Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload)
}

/** The staged-files folder of share `shareId` (`<epoch>-<UUID>.json` → `<epoch>-<UUID>.files`). */
function shareFilesFolder(shareId: string) {
  return `${shareId.slice(0, -'.json'.length)}.files`
}

/** A manifest file entry's path, only when it names a file inside that share's own folder (SEC-1). */
function stagedFilePath(shareId: string, value: unknown) {
  if (typeof value !== 'string') return null
  const parts = value.split('/')
  if (parts.length !== 3 || parts[0] !== shareFilesFolder(shareId)) return null
  return parts.slice(1).every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes('\\')) ? value : null
}

/**
 * One file for the capture intake (F1): its size is checked from `stat` before it is read (F3),
 * then the intake owner types it from its bytes (F2; an old Office file is refused), and the
 * reason is returned when it can't be kept. The Share extension's staged files and files dropped
 * on the Dock icon both come through here. The declared type is kept only where the bytes and the
 * name name nothing more specific.
 */
export async function readIntakeFile(fullPath: string, name: string, declaredMimeType = '', logFields: Record<string, string> = {}): Promise<{ file: InboxImportFile } | { failure: string }> {
  try {
    const tooLarge = intakeSizeRejection(name, (await stat(fullPath)).size, 'source')
    if (tooLarge) return { failure: tooLarge.message }
    const bytes = new Uint8Array(await readFile(fullPath))
    const intake = await inspectIntakeBytes(name, bytes, 'source')
    if (!intake.ok) return { failure: intake.message }
    const declared = /^[\w.+-]+\/[\w.+-]+$/u.test(declaredMimeType) ? declaredMimeType : ''
    const mimeType = intake.mediaType.mime === genericBinaryMime && declared ? declared : intake.mediaType.mime
    return { file: { name, mimeType, bytes } }
  } catch (error) {
    poutineElectronLogger.exception('mac_share.staged_file_read_failed', error, logFields)
    return { failure: `${name} could not be read.` }
  }
}

/**
 * The share's staged files, read only after their size was checked from `stat` (F3: nothing over
 * maxSourceBytes is read), and the reason for each one that can't be kept.
 */
async function stagedShareFiles(incomingDir: string, shareId: string, raw: unknown): Promise<{ files: InboxImportFile[]; failures: string[] }> {
  const files: InboxImportFile[] = []
  const failures: string[] = []
  for (const entry of Array.isArray(raw) ? raw as unknown[] : []) {
    const record = isPayloadObject(entry) ? entry as Record<string, unknown> : {}
    const path = stagedFilePath(shareId, record.path)
    const name = path?.split('/').at(-1) ?? cleanString(record.name)
    if (!path) {
      failures.push(`${name || 'A shared file'} was not saved: its place in the share folder is not valid.`)
      continue
    }
    const read = await readIntakeFile(join(incomingDir, path), name, cleanString(record.mimeType), { shareId })
    if ('failure' in read) failures.push(read.failure)
    else files.push(read.file)
  }
  return { files, failures }
}

function manifestFailures(raw: unknown) {
  return (Array.isArray(raw) ? raw as unknown[] : []).map(cleanString).filter(Boolean)
}

/** One share the extension left on disk, named by its file (`<epoch>-<UUID>.json`), with the items it could not keep. */
export type MacShareEntry = { shareId: string; command: PoutineAppCommand; failures: string[] }

/** A share id is the bare file name the Share extension wrote: no folder part, so an ack can't name another file (SEC-1). */
function isMacShareId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && /^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/u.test(value) && !value.includes('..')
}

/** A share file the app could not open, already moved to `incoming/failed/`. */
export type MacShareFailure = { shareId: string; reason: string; movedTo: string }

export type MacShareQueueRead = { shares: MacShareEntry[]; failed: MacShareFailure[] }

/** Where a share file that can't be opened goes: kept for the user, never deleted (W7b). */
function macShareFailedDirectory(incomingDir: string) {
  return join(incomingDir, 'failed')
}

/**
 * The shares waiting in the app group's `incoming/` folder, oldest first. Nothing is deleted
 * here: a share stays on disk until the renderer acknowledges it, after its Quick Entry save
 * succeeded or the user discarded it (`acknowledgeMacShare`), so a quit, a crash or a window
 * with no vault never loses one (STORE-4). A file that is not JSON (a BOM is fine), or holds
 * nothing to save (empty, a file only, non-string values), is moved to `incoming/failed/` and
 * reported, so it is neither re-read on every wake nor lost without a word (W7b, FR14). No folder (an
 * extension built with no team has no app group) reads nothing.
 */
export async function readMacShareQueue(incomingDir: string | null): Promise<MacShareQueueRead> {
  if (!incomingDir) return { shares: [], failed: [] }
  const failedDir = macShareFailedDirectory(incomingDir)
  try {
    await mkdir(failedDir, { recursive: true })
  } catch {
    return { shares: [], failed: [] }
  }

  let entries: string[]
  try {
    entries = await readdir(incomingDir)
  } catch {
    return { shares: [], failed: [] }
  }

  const shares: MacShareEntry[] = []
  const failed: MacShareFailure[] = []
  for (const entry of entries.filter(isMacShareId).sort(compareCodePoints)) {
    let reason: string
    try {
      const text = (await readFile(join(incomingDir, entry), 'utf8')).replace(/^\uFEFF/u, '')
      const payload = JSON.parse(text) as unknown
      const staged = isPayloadObject(payload) ? await stagedShareFiles(incomingDir, entry, payload.files) : { files: [], failures: [] }
      const failures = isPayloadObject(payload) ? [...manifestFailures(payload.failures), ...staged.failures] : []
      const command = isPayloadObject(payload) ? appCommandFromMacSharePayload(payload, staged.files) : null
      if (command) {
        shares.push({ shareId: entry, command: { ...command, shareId: entry }, failures })
        continue
      }
      reason = failures.length > 0 ? `nothing in it could be saved (${failures.join(' ')})` : 'it holds no text, link or file'
    } catch (error) {
      poutineElectronLogger.exception('mac_share.queue_entry_read_failed', error, { entry })
      reason = 'its file could not be read'
    }
    const movedTo = join(failedDir, entry)
    try {
      await renamePath(join(incomingDir, entry), movedTo)
      await moveStagedFiles(incomingDir, entry, failedDir)
      failed.push({ shareId: entry, reason, movedTo })
    } catch (error) {
      poutineElectronLogger.exception('mac_share.queue_entry_move_failed', error, { entry })
    }
  }
  await removeUnfinishedShares(incomingDir, entries)
  return { shares, failed }
}

/** A share kept in failed/ keeps its staged files beside it. */
async function moveStagedFiles(incomingDir: string, shareId: string, failedDir: string) {
  const folder = shareFilesFolder(shareId)
  try {
    await renamePath(join(incomingDir, folder), join(failedDir, folder))
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error
  }
}

/** Staged files of a share the extension never finished (no manifest, over an hour old): copies, removed. */
async function removeUnfinishedShares(incomingDir: string, entries: readonly string[], now = nowMs()) {
  const manifests = new Set(entries.filter(isMacShareId))
  for (const entry of entries) {
    if (!entry.endsWith('.files') || manifests.has(`${entry.slice(0, -'.files'.length)}.json`)) continue
    try {
      if (now - (await stat(join(incomingDir, entry))).mtimeMs > unfinishedShareAgeMs) removeTreeSync(join(incomingDir, entry))
    } catch (error) {
      poutineElectronLogger.exception('mac_share.unfinished_share_remove_failed', error, { entry })
    }
  }
}

/** The notice a window shows for a share that could not be opened. */
export function macShareFailedCommand(failure: MacShareFailure): PoutineAppCommand {
  return { id: 'share.failed', shareId: failure.shareId, text: `A shared item could not be opened because ${failure.reason}. Its file was kept at ${failure.movedTo}.` }
}

/** The notice for the items of an opened share the extension or the app could not keep (SM3). */
function macShareItemsFailedCommand(share: MacShareEntry): PoutineAppCommand {
  return { id: 'share.failed', shareId: share.shareId, text: `Part of a share wasn't saved: ${share.failures.join(' ')}` }
}

/** Deletes one acknowledged share's file and its staged files (already gone is fine). */
export async function acknowledgeMacShare(shareId: string, incomingDir: string | null) {
  if (!isMacShareId(shareId)) throw new Error('Not a share id.')
  if (!incomingDir) return
  await removeTree(join(incomingDir, shareFilesFolder(shareId)))
  try {
    await removePathIfPresent(join(incomingDir, shareId))
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error
  }
}

export type MacShareInboxDeps = {
  read(): Promise<MacShareQueueRead>
  remove(shareId: string): Promise<void>
  /** Hands one share to the windows (main's app-command delivery). */
  send(command: PoutineAppCommand): void
  log?(event: string, error: unknown): void
}

/**
 * Main's one consumer of the share folder. Consumption is single-flight: `open-url`, app-ready
 * and a window becoming ready can all ask at once (a cold start sends two), and a call made
 * while one runs only makes it read once more, so a share is sent once. A sent share stays
 * claimed until it is acknowledged; the page it reached going away (closed, reloaded, crashed)
 * releases its claims, and the next consume sends them again.
 *
 * A read of the folder and an acknowledgement never overlap: they run one after another on one
 * chain. A read that listed a share's file just before its acknowledgement deleted it and
 * dropped its claim would otherwise see an unclaimed share and send it again, opening a saved
 * share a second time (tests/electron/quick-entry.e2e.ts).
 */
export function createMacShareInbox(deps: MacShareInboxDeps) {
  /** shareId → the page (webContents id) showing it, or null while it waits for one. */
  const claimed = new Map<string, number | null>()
  let running: Promise<void> | null = null
  let again = false
  /** The read/acknowledge chain: each job starts after the one before it settled. */
  const chain = serialChain()
  function serially<T>(job: () => Promise<T>): Promise<T> {
    return chain.run(job)
  }

  async function drain() {
    do {
      again = false
      let shares: MacShareEntry[] = []
      try {
        const read = await deps.read()
        shares = read.shares
        // The file has already left the queue, so each failure is told exactly once.
        for (const failure of read.failed) deps.send(macShareFailedCommand(failure))
      } catch (error) {
        deps.log?.('mac_share.queue_consume_failed', error)
      }
      for (const share of shares) {
        if (claimed.has(share.shareId)) continue
        claimed.set(share.shareId, null)
        deps.send(share.command)
        // What the share could not keep goes to the notice tray with it (SM3).
        if (share.failures.length > 0) deps.send(macShareItemsFailedCommand(share))
      }
    } while (again)
  }

  return {
    consume(): Promise<void> {
      if (running) {
        again = true
        return running
      }
      running = serially(drain).finally(() => {
        running = null
      })
      return running
    },
    /** A share reached a page's command listener. */
    delivered(shareId: string, receiver: number) {
      if (claimed.has(shareId)) claimed.set(shareId, receiver)
    },
    /** The page went away without acknowledging its shares: the next consume sends them again. */
    release(receiver: number) {
      let released = 0
      for (const [shareId, owner] of claimed) {
        if (owner !== receiver) continue
        claimed.delete(shareId)
        released += 1
      }
      return released
    },
    /** Saved or discarded: the file is deleted. Only a share this inbox sent can be acknowledged. */
    acknowledge(shareId: unknown): Promise<{ ok: true }> {
      return serially(async () => {
        if (!isMacShareId(shareId) || !claimed.has(shareId)) throw new Error('Unknown share.')
        await deps.remove(shareId)
        claimed.delete(shareId)
        return { ok: true }
      })
    },
    claimedShareIds: () => [...claimed.keys()].sort(compareCodePoints),
  }
}

/** What asked main to read the share folder. */
export type MacShareConsumeReason = 'open-url' | 'app-ready' | 'listener-ready' | 'page-released'

/**
 * Whether main may read the share folder for `reason`. On macOS 15 and later the app group
 * container is the Share extension's, and a process the group's entitlement does not authorize
 * (a dev or ad-hoc signed Electron) is held in `open()` while macOS asks the user whether Poutine
 * may "access data from other apps" (verified on macOS 26: the read blocks until the prompt is
 * answered). Such a build reads it only when the user has just shared (the extension's
 * `poutine://share` wake), or once that has happened in this run (macOS remembers the answer),
 * never on a plain launch. A packaged build, signed with the group entitlement, and a test
 * profile reading its own folder read it whenever asked.
 */
export function macShareReadAllowed(input: { reason: MacShareConsumeReason; groupEntitled: boolean; temporaryProfile: boolean; askedThisRun: boolean }) {
  return input.temporaryProfile || input.groupEntitled || input.reason === 'open-url' || input.askedThisRun
}

export function isMacShareWakeUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'poutine:' && url.hostname === 'share'
  } catch {
    // best-effort: a value that is not a poutine share URL is not one
    return false
  }
}

function cleanString(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}
