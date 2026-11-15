import { errorMessage } from '../../domain/errors'
import { isMirrorConflictId, type MirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import {
  parseMirrorLinks,
  parseMirrorRecords,
  serializeMirrorLinks,
  serializeMirrorRecords,
  trackerMirrorLinksRelativePath,
  trackerMirrorRecordsRelativePath,
} from '../../domain/trackerMirror/mirrorLinks'
import type { MirrorConflictInbox, MirrorCreateAttemptStore, MirrorRecordStore } from '../../domain/trackerMirror/mirrorPorts'
import type { MirrorLink, MirrorRunSummary } from '../../domain/trackerMirror/mirrorTypes'
import { platformApi } from '../../platform/platformApi'
import { readVaultTextIfPresent } from '../vaultFileRead'
import { parseConflictInbox } from '../../domain/conflictInboxFile'
import { conflictInboxRelativePath } from '../localSaveConflictInbox'
import { writeVaultTextIfUnchanged } from '../vaultTextFileWrite'
import { contentRevision } from '../../domain/contentRevision'
import type { TrackerMirrorDeviceState } from './trackerMirrorService'
import { isRecord } from '../../domain/unknownText'
import { decodeJsonOrThrow, isPartialRecord } from '../../domain/jsonDecode'
import { markdownTextLines } from '../../domain/markdownLineEndings'
import { trimTrailingSlashes } from '../../domain/trailingTrim'

/**
 * File-backed tracker mirror storage over vault-relative text files
 * (docs/tracker-mirror.md "Storage"): synced links and records under
 * `settings/`, the device-local conflict inbox, poll state and run log
 * under `.poutine/`.
 */
export type VaultTextFiles = {
  read(relativePath: string): Promise<string | null>
  /** Compare-before-write, the only write (Z7): writes only while the file still holds
   *  `expected` (null = absent); false when it changed. */
  writeIfUnchanged(relativePath: string, text: string, expected: string | null): Promise<boolean>
  append(relativePath: string, text: string): Promise<void>
}

/** Writes `text` over the `expected` text read before; another writer's change meanwhile is never overwritten. */
async function replaceText(files: Pick<VaultTextFiles, 'writeIfUnchanged'>, relativePath: string, text: string, expected: string | null) {
  if (text === expected) return
  if (!(await files.writeIfUnchanged(relativePath, text, expected))) {
    throw new Error(`${relativePath} changed while Poutine was saving it, so it was not overwritten.`)
  }
}

/**
 * A store's files, each written only over the text the store last read or wrote (Z7): a save
 * after the sync helper or another window changed the file refuses instead of overwriting it.
 */
function trackedTextFiles(files: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>) {
  const seen = new Map<string, string | null>()
  return {
    async read(relativePath: string) {
      const text = await files.read(relativePath)
      seen.set(relativePath, text)
      return text
    },
    async save(relativePath: string, text: string) {
      const expected = seen.has(relativePath) ? seen.get(relativePath) ?? null : await files.read(relativePath)
      await replaceText(files, relativePath, text, expected)
      seen.set(relativePath, text)
    },
  }
}

const trackerMirrorStateRelativePath = '.poutine/tracker-mirror/state.json'
export const trackerMirrorRunLogRelativePath = '.poutine/tracker-mirror/runs.jsonl'
const stateFormat = 'poutine.tracker-mirror-state.v1'

export function platformVaultTextFiles(root: string): VaultTextFiles {
  const base = trimTrailingSlashes(root)
  // null only when the file is absent; a file that can't be read throws (READ-2).
  const read = async (relativePath: string) => readVaultTextIfPresent(`${base}/${relativePath}`)
  const writeIfUnchanged = async (relativePath: string, text: string, expected: string | null) => {
    const result = await writeVaultTextIfUnchanged(`${base}/${relativePath}`, text, expected === null ? null : contentRevision(expected))
    return result.ok
  }
  return {
    read,
    writeIfUnchanged,
    async append(relativePath, text) {
      const api = platformApi()
      if (api?.appendFile) {
        await api.appendFile(`${base}/${relativePath}`, text)
        return
      }
      const current = await read(relativePath)
      await replaceText({ writeIfUnchanged }, relativePath, `${current ?? ''}${text}`, current)
    },
  }
}

export async function loadMirrorLinks(files: Pick<VaultTextFiles, 'read'>): Promise<MirrorLink[]> {
  return parseMirrorLinks(await files.read(trackerMirrorLinksRelativePath))
}

/** Changes the links over the file as read now: a link another device added meanwhile is never dropped. */
export async function updateMirrorLinks(files: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>, update: (current: MirrorLink[]) => readonly MirrorLink[]): Promise<void> {
  const current = await files.read(trackerMirrorLinksRelativePath)
  await replaceText(files, trackerMirrorLinksRelativePath, serializeMirrorLinks(update(parseMirrorLinks(current))), current)
}

/** Records are written only when their serialization changed, so a run
 *  over unchanged data never produces a sync commit. */
export function createFileMirrorRecordStore(source: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>): MirrorRecordStore {
  const files = trackedTextFiles(source)
  return {
    async load(linkId) {
      const path = trackerMirrorRecordsRelativePath(linkId)
      const text = await files.read(path)
      try {
        return parseMirrorRecords(text)
      } catch (error) {
        throw new Error(`${path} is not a records file this version can read: ${errorMessage(error)}`, { cause: error })
      }
    },
    async save(linkId, records) {
      await files.save(trackerMirrorRecordsRelativePath(linkId), serializeMirrorRecords(linkId, records))
    },
  }
}

/** The shared conflict inbox: [] only when absent; an unparseable file throws (READ-2). */
async function readInbox(files: Pick<VaultTextFiles, 'read'>): Promise<Array<Record<string, unknown>>> {
  return parseConflictInbox(await files.read(conflictInboxRelativePath))
}

const maxInboxWriteAttempts = 3

export function createFileMirrorConflictInbox(files: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>): MirrorConflictInbox {
  return {
    async openConflictIds() {
      const ids = (await readInbox(files)).map((entry) => entry.id).filter((id): id is string => typeof id === 'string' && isMirrorConflictId(id))
      return new Set(ids)
    },
    async record(conflict: MirrorClashConflict) {
      await replaceText(files, conflict.copyPath, `${JSON.stringify(conflict.record, null, 2)}\n`, await files.read(conflict.copyPath))
      // The inbox is shared with the sync helper: rewrite it only over the text read
      // (compare-before-write), never over a file that could not be read or parsed.
      for (let attempt = 1; ; attempt += 1) {
        const current = await files.read(conflictInboxRelativePath)
        const entries = parseConflictInbox(current).filter((entry) => entry.id !== conflict.id)
        const text = `${JSON.stringify([...entries, conflict.entry], null, 2)}\n`
        if (await files.writeIfUnchanged(conflictInboxRelativePath, text, current)) return
        if (attempt >= maxInboxWriteAttempts) throw new Error(`${conflictInboxRelativePath} kept changing while recording a conflict; it was not overwritten.`)
      }
    },
  }
}

export function createFileMirrorStateStore(source: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>) {
  const files = trackedTextFiles(source)
  return {
    /** {} only when the file is absent; one that can't be read or parsed throws, so no save overwrites it (READ-2). */
    async load(): Promise<Record<string, TrackerMirrorDeviceState>> {
      const text = await files.read(trackerMirrorStateRelativePath)
      if (text === null) return {}
      const parsed = decodeJsonOrThrow(text, isRecord)
      if (parsed.format !== stateFormat || !parsed.links || typeof parsed.links !== 'object') throw new Error(`${trackerMirrorStateRelativePath} isn't a tracker state file Poutine can read.`)
      return parsed.links as Record<string, TrackerMirrorDeviceState>
    },
    async save(state: Record<string, TrackerMirrorDeviceState>) {
      await files.save(trackerMirrorStateRelativePath, `${JSON.stringify({ format: stateFormat, links: state })}\n`)
    },
  }
}

function trackerMirrorCreateAttemptsRelativePath(linkId: string): string {
  return `.poutine/tracker-mirror/${linkId}-creates.json`
}

/** The creates in flight of one link (device-local; see MirrorCreateAttemptStore): {} only when
 *  the file is absent; a file that can't be read or parsed throws (READ-2). */
export function createFileMirrorCreateAttemptStore(source: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>): MirrorCreateAttemptStore {
  const files = trackedTextFiles(source)
  return {
    async load(linkId) {
      const path = trackerMirrorCreateAttemptsRelativePath(linkId)
      const text = await files.read(path)
      if (!text?.trim()) return {}
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${path} is not a list of creates this version can read.`)
      const attempts: Record<string, string> = {}
      for (const [taskId, at] of Object.entries(parsed as Record<string, unknown>)) if (typeof at === 'string') attempts[taskId] = at
      return attempts
    },
    async save(linkId, attempts) {
      await files.save(trackerMirrorCreateAttemptsRelativePath(linkId), `${JSON.stringify(attempts)}\n`)
    },
  }
}

export type MirrorExternalTeamRef = { externalId: string; name?: string }

function trackerMirrorTeamMapRelativePath(linkId: string): string {
  return `.poutine/tracker-mirror/${linkId}-teams.json`
}

/** External ↔ Poutine team refs a run learned by matching tracker teams to
 *  Poutine teams by name (docs/tracker-mirror.md "People and teams"). Kept
 *  device-local like the poll state — only the runner device needs it, and
 *  it is a derived cache, never authoritative. */
export function createFileMirrorTeamMapStore(source: Pick<VaultTextFiles, 'read' | 'writeIfUnchanged'>) {
  const files = trackedTextFiles(source)
  return {
    /** {} only when the file is absent; one that can't be read or parsed throws, so no save overwrites it (READ-2). */
    async load(linkId: string): Promise<Record<string, MirrorExternalTeamRef>> {
      const path = trackerMirrorTeamMapRelativePath(linkId)
      const text = await files.read(path)
      if (text === null) return {}
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${path} isn't a team map Poutine can read.`)
      return parsed as Record<string, MirrorExternalTeamRef>
    },
    async save(linkId: string, map: Record<string, MirrorExternalTeamRef>): Promise<void> {
      await files.save(trackerMirrorTeamMapRelativePath(linkId), `${JSON.stringify(map)}\n`)
    },
  }
}

export async function appendMirrorRunLog(files: Pick<VaultTextFiles, 'append'>, summary: MirrorRunSummary): Promise<void> {
  await files.append(trackerMirrorRunLogRelativePath, `${JSON.stringify(summary)}\n`)
}

/** The run log, newest first; torn or malformed lines are skipped. */
export function parseMirrorRunLog(text: string | null | undefined, limit = 50): MirrorRunSummary[] {
  const entries: MirrorRunSummary[] = []
  const lines = markdownTextLines((text ?? ''))
  for (let index = lines.length - 1; index >= 0 && entries.length < limit; index -= 1) {
    const line = (lines[index] ?? '').trim()
    if (!line.startsWith('{')) continue
    try {
      const value = decodeJsonOrThrow(line, isPartialRecord<MirrorRunSummary>)
      if (typeof value.linkId === 'string' && typeof value.startedAt === 'string' && value.counts && typeof value.counts === 'object') entries.push(value as MirrorRunSummary)
    } catch {
      // best-effort: a torn last line of the run log is skipped
    }
  }
  return entries
}
