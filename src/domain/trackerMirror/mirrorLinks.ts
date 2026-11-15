import { urlOriginAndPath, trimTrailingUrlSlash } from '../baseUrl'
import { base32 } from '../base32'
import { sha256Bytes } from '../sha256'
import type { TaskStatus } from '../types'
import { mirrorFieldNames, trackerKinds, type MirrorFieldValues, type MirrorLink, type MirrorPendingClash, type MirrorRecord, type TrackerKind } from './mirrorTypes'
import { asciiIdPart } from '../ids'
import { compareCodePoints } from '../compareCodePoints'
import { isRecord } from '../unknownText'
import { decodeJsonOrThrow } from '../jsonDecode'

/**
 * Where the tracker mirror keeps its data (docs/tracker-mirror.md "Storage"):
 *
 * - links: `settings/tracker-mirror.json` — synced with the vault so every
 *   member's device sees the link and mirrors it with its own token;
 * - per-link records (the merge base): device-local in
 *   `.poutine/tracker-mirror/records/<linkId>.json`, so no two devices write one file;
 * - poll state, status, the run log and the creates in flight stay device-local
 *   under `.poutine/tracker-mirror/` (src/services/trackerMirror/trackerMirrorFiles.ts)
 *   so polling never produces a sync commit.
 */
export const trackerMirrorLinksRelativePath = 'settings/tracker-mirror.json'
const linksFormat = 'poutine.tracker-mirror.v1'
const recordsFormat = 'poutine.tracker-mirror-records.v1'

export function trackerMirrorRecordsRelativePath(linkId: string): string {
  if (!/^mirror_[a-z0-9_]+$/u.test(linkId)) throw new Error(`Invalid mirror link id: ${linkId}`)
  return `.poutine/tracker-mirror/records/${linkId}.json`
}

export function createMirrorLinkId(random: () => string = () => globalThis.crypto.randomUUID()): string {
  return `mirror_${asciiIdPart(random(), '').slice(0, 16)}`
}

/** The Poutine statuses a tracker status may map to: not `skipped`, which only the scheduler
 *  sets (a connector closes the item with `trackerSkippedLabel` and reads it back). */
export const mirrorStatusMapTargets: readonly TaskStatus[] = ['new', 'open', 'done']

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseLink(value: unknown): MirrorLink | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = stringField(raw.id)
  const tracker = stringField(raw.tracker) as TrackerKind
  const siteUrl = stringField(raw.siteUrl)
  const external = raw.external && typeof raw.external === 'object' ? raw.external as Record<string, unknown> : {}
  const projectKey = stringField(external.projectKey)
  const poutineProjectId = stringField(raw.poutineProjectId)
  if (!/^mirror_[a-z0-9_]+$/u.test(id) || !trackerKinds.includes(tracker) || !siteUrl || !projectKey || !poutineProjectId) return null
  const statusMap: Record<string, TaskStatus> = {}
  if (raw.statusMap && typeof raw.statusMap === 'object') {
    for (const [name, status] of Object.entries(raw.statusMap as Record<string, unknown>)) {
      if (typeof status === 'string' && (mirrorStatusMapTargets as readonly string[]).includes(status)) statusMap[name] = status as TaskStatus
    }
  }
  const flavor = raw.flavor === 'cloud' || raw.flavor === 'datacenter' ? raw.flavor : undefined
  const options = raw.options && typeof raw.options === 'object' && !Array.isArray(raw.options) ? raw.options as MirrorLink['options'] : undefined
  return {
    id,
    tracker,
    siteUrl,
    ...(flavor ? { flavor } : {}),
    external: {
      projectKey,
      ...(stringField(external.projectName) ? { projectName: stringField(external.projectName) } : {}),
      ...(stringField(external.jql) ? { jql: stringField(external.jql) } : {}),
    },
    poutineProjectId,
    enabled: raw.enabled !== false,
    ...(Object.keys(statusMap).length > 0 ? { statusMap } : {}),
    ...(options ? { options } : {}),
    createdAt: stringField(raw.createdAt),
  }
}

/** Links from the file; malformed entries are dropped, not fatal. */
export function parseMirrorLinks(text: string | null | undefined): MirrorLink[] {
  if (!text?.trim()) return []
  try {
    const parsed = decodeJsonOrThrow(text, isRecord)
    if (parsed.format !== linksFormat || !Array.isArray(parsed.links)) return []
    return parsed.links.map(parseLink).filter((link): link is MirrorLink => link !== null)
  } catch {
    // best-effort: text that is not a link list reads as none
    return []
  }
}

export function serializeMirrorLinks(links: readonly MirrorLink[]): string {
  const sorted = [...links].sort((a, b) => compareCodePoints(a.createdAt, b.createdAt) || compareCodePoints(a.id, b.id))
  return `${JSON.stringify({ format: linksFormat, links: sorted }, null, 2)}\n`
}

/** A site URL as compared everywhere (origin + path, no trailing slash, lower case). */
function mirrorSiteKey(siteUrl: string): string {
  try {
    const url = new URL(siteUrl.trim())
    return urlOriginAndPath(url).toLowerCase()
  } catch {
    return trimTrailingUrlSlash(siteUrl.trim()).toLowerCase()
  }
}

/** The tracker project a link mirrors (tracker, site, project), whatever its filter: two links
 *  of one vault on one project would each adopt the other's tasks (docs/tracker-mirror.md). */
function mirrorLinkScopeKey(link: Pick<MirrorLink, 'tracker' | 'siteUrl' | 'external'>): string {
  return `${link.tracker}|${mirrorSiteKey(link.siteUrl)}|${link.external.projectKey.trim().toLowerCase()}`
}

/** Another link of `links` on the same tracker project as `candidate`, or null. A JQL or label
 *  filter does not make two links on one project safe: filters can overlap. */
export function mirrorLinkScopeConflict(links: readonly MirrorLink[], candidate: Pick<MirrorLink, 'id' | 'tracker' | 'siteUrl' | 'external'>): MirrorLink | null {
  const key = mirrorLinkScopeKey(candidate)
  return links.find((link) => link.id !== candidate.id && mirrorLinkScopeKey(link) === key) ?? null
}

/** Whether `link` yields to an earlier link on its tracker project (the first link created runs). */
export function mirrorLinkShadowedBy(links: readonly MirrorLink[], link: MirrorLink): MirrorLink | null {
  const key = mirrorLinkScopeKey(link)
  return links.find((other) => other.id !== link.id && mirrorLinkScopeKey(other) === key
    && (other.createdAt < link.createdAt || (other.createdAt === link.createdAt && other.id < link.id))) ?? null
}

const connectionIdMaxLength = 60

/** Per-device credential key for a tracker site: every link to the same site
 *  shares one token on a device (secret `trackerCredential_<id>`). A tracker
 *  under a path (`https://tools.corp.example/jira`) is keyed by host and path,
 *  so two trackers on one host never share a credential (the relay would send
 *  one tracker's token to the other) or a tracker account; a tracker at the root
 *  of its host keeps its host-only id. An id beyond the secret-name limit ends
 *  in a hash of the whole address. */
export function trackerConnectionId(link: Pick<MirrorLink, 'tracker' | 'siteUrl'>): string {
  let host = link.siteUrl
  let path = ''
  try {
    const url = new URL(link.siteUrl)
    host = url.host
    path = trimTrailingUrlSlash(url.pathname)
  } catch {
    // best-effort: a URL that does not parse keeps the raw text
  }
  const idPart = (text: string) => asciiIdPart(text, '_')
  const hostId = `${link.tracker}-${idPart(host)}`
  if (!path) return hostId.slice(0, connectionIdMaxLength)
  const id = `${hostId}_${idPart(path)}`
  if (id.length <= connectionIdMaxLength) return id
  const hash = base32(sha256Bytes(`${link.tracker}\n${mirrorSiteKey(link.siteUrl)}`)).toLowerCase().slice(0, 12)
  return `${id.slice(0, connectionIdMaxLength - hash.length - 1)}-${hash}`
}

/** A tracker account as stored on a person (`[external] trackerAccounts`):
 *  `<connection id>:<tracker user id>` — per site, like the credential. */
export function mirrorTrackerAccountKey(link: Pick<MirrorLink, 'tracker' | 'siteUrl'>, externalId: string): string {
  return `${trackerConnectionId(link)}:${externalId}`
}

/** The tracker user id in `key` when it belongs to this link's site. */
export function mirrorTrackerAccountFromKey(link: Pick<MirrorLink, 'tracker' | 'siteUrl'>, key: string): string | null {
  const prefix = mirrorTrackerAccountKey(link, '')
  return key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : null
}

function orderedValues(values: MirrorFieldValues): MirrorFieldValues {
  const ordered: MirrorFieldValues = {}
  for (const field of mirrorFieldNames) {
    const value = values[field]
    if (value !== undefined) (ordered as Record<string, unknown>)[field] = Array.isArray(value) ? [...value].sort(compareCodePoints) : value
  }
  return ordered
}

function orderedRecord(record: MirrorRecord): MirrorRecord {
  const pending: Partial<Record<string, MirrorPendingClash>> = {}
  for (const field of mirrorFieldNames) {
    const clash = record.pending?.[field]
    if (clash) pending[field] = { conflictId: clash.conflictId, local: clash.local ?? null, remote: clash.remote ?? null }
  }
  return {
    taskId: record.taskId,
    externalId: record.externalId,
    ...(record.externalKey ? { externalKey: record.externalKey } : {}),
    ...(record.remoteUpdated ? { remoteUpdated: record.remoteUpdated } : {}),
    base: orderedValues(record.base),
    ...(Object.keys(pending).length > 0 ? { pending } : {}),
    ...(record.localGone ? { localGone: true } : {}),
    ...(record.remoteGone ? { remoteGone: true } : {}),
  }
}

/** One record per line, sorted by task id, so concurrent edits merge cleanly
 *  and an unchanged run serializes byte-identically. */
export function serializeMirrorRecords(linkId: string, records: readonly MirrorRecord[]): string {
  const lines = [...records]
    .sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0))
    .map((record) => `    ${JSON.stringify(orderedRecord(record))}`)
  return `{\n  "format": "${recordsFormat}",\n  "linkId": ${JSON.stringify(linkId)},\n  "records": [\n${lines.join(',\n')}${lines.length ? '\n' : ''}  ]\n}\n`
}

/** The records in a records file; empty text is no records. A file that is not this
 *  build's records format, holds a record of an unreadable shape, or lists one task id
 *  or tracker id twice throws: reading it as "no records" (or letting one duplicate
 *  shadow the other) would make the next run create tasks on the tracker again (READ-2). */
export function parseMirrorRecords(text: string | null | undefined): MirrorRecord[] {
  if (!text?.trim()) return []
  const parsed = decodeJsonOrThrow(text, isRecord)
  if (parsed.format !== recordsFormat || !Array.isArray(parsed.records)) throw new Error('not a mirror records file')
  const taskIds = new Set<string>()
  const externalIds = new Set<string>()
  return parsed.records.map((record, index) => {
    const candidate = (record && typeof record === 'object' ? record : {}) as Partial<MirrorRecord>
    if (typeof candidate.taskId !== 'string' || typeof candidate.externalId !== 'string' || !candidate.base || typeof candidate.base !== 'object') {
      throw new Error(`record ${index + 1} is unreadable`)
    }
    if (taskIds.has(candidate.taskId)) throw new Error(`task ${candidate.taskId} has more than one record`)
    if (externalIds.has(candidate.externalId)) throw new Error(`tracker item ${candidate.externalId} has more than one record`)
    taskIds.add(candidate.taskId)
    externalIds.add(candidate.externalId)
    return candidate as MirrorRecord
  })
}
