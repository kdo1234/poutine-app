/**
 * The one main-to-renderer notice channel (docs/design/notice-channel.md): main sends a code, never a
 * sentence; the renderer owns the words. The closed `NoticeCode` set grows with each failure that
 * gets a producer. The payload is untrusted data at the IPC edge (SEC-1): `parseNoticeEvent` is the
 * only way in, and it drops anything that is not exactly this shape.
 */
import type { VaultCommitHealth } from '../domain/vaultCommitHealth'
import type { RestoreLeftovers } from '../domain/vaultWatch'
import { restoreRecoveredNoticeKey, vaultCommitNoticeKey, vaultReadErrorNoticeKey, vaultReadErrorNoticePrefix } from '../domain/vaultNoticeKeys'

export const noticeCodes = ['agent-run-failed', 'quick-entry-failed', 'send-to-inbox-failed', 'restart-failed', 'vault-read-failed', 'vault-commit-failed', 'restore-recovered', 'browser-download-failed', 'text-recognition-preparing'] as const

export type NoticeCode = (typeof noticeCodes)[number]

type NoticeSubject = { root?: string; path?: string; objectId?: string; name?: string }

export type NoticeEvent = {
  /** Replaces or resolves the notice with this key (same key = same problem). */
  key: string
  op: 'raise' | 'resolve'
  code: NoticeCode
  /** Slots the copy needs. Never a sentence, never a stack. */
  subject?: NoticeSubject
  /** Node errno, IPC-carried code or CodedError code: the cause. */
  cause?: string
  /** A commit retry's schedule: the attempt about to be made and when (epoch ms). */
  retry?: { attempt: number; nextAt: number }
  /** How many files a restore left aside. */
  count?: number
  /** Main's ref when main already logged the event; the store adds one if absent. */
  ref?: string
  /** Main already posted the OS notification for this outcome: the renderer posts none. */
  osPosted?: boolean
}

const subjectKeys = ['root', 'path', 'objectId', 'name'] as const
const maxField = 1024

function boundedString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxField ? value : null
}

function parseSubject(value: unknown): NoticeSubject | null | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const subject: NoticeSubject = {}
  for (const key of Object.keys(record)) if (!(subjectKeys as readonly string[]).includes(key)) return null
  for (const key of subjectKeys) {
    if (record[key] === undefined) continue
    const text = boundedString(record[key])
    if (text === null) return null
    subject[key] = text
  }
  return subject
}

/** The event when `value` is exactly a `NoticeEvent` with a known code; otherwise null (the caller drops it). */
export function parseNoticeEvent(value: unknown): NoticeEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const allowed = ['key', 'op', 'code', 'subject', 'cause', 'retry', 'count', 'ref', 'osPosted']
  if (Object.keys(record).some((key) => !allowed.includes(key))) return null
  const key = boundedString(record.key)
  if (key === null) return null
  if (record.op !== 'raise' && record.op !== 'resolve') return null
  if (typeof record.code !== 'string' || !(noticeCodes as readonly string[]).includes(record.code)) return null
  const subject = parseSubject(record.subject)
  if (subject === null) return null
  const event: NoticeEvent = { key, op: record.op, code: record.code as NoticeCode }
  if (subject) event.subject = subject
  for (const field of ['cause', 'ref'] as const) {
    if (record[field] === undefined) continue
    const text = boundedString(record[field])
    if (text === null) return null
    event[field] = text
  }
  if (record.count !== undefined) {
    if (!Number.isInteger(record.count) || (record.count as number) < 0) return null
    event.count = record.count as number
  }
  if (record.retry !== undefined) {
    const retry = record.retry as Record<string, unknown> | null
    if (!retry || typeof retry !== 'object' || Object.keys(retry).length !== 2) return null
    if (!Number.isInteger(retry.attempt) || !Number.isFinite(retry.nextAt)) return null
    event.retry = { attempt: retry.attempt as number, nextAt: retry.nextAt as number }
  }
  if (record.osPosted !== undefined) {
    if (typeof record.osPosted !== 'boolean') return null
    event.osPosted = record.osPosted
  }
  return event
}

/**
 * What one index batch found for the vault at `root` (SE4, D-SE3), as notice events: a raise for
 * each file in `errors` (vault-relative path, the read's message as cause), and a resolve for
 * each file in `covered` the batch read without an error. `covered` null: the batch read every
 * file, so a sweep resolve (the vault as subject, no path) comes first and clears every read-error
 * notice of the vault, whoever raised it, before the raises of this batch.
 */
export function readErrorNoticeEvents(root: string, covered: readonly string[] | null, errors: readonly { path: string; message: string }[]): NoticeEvent[] {
  const failed = new Set(errors.map((error) => error.path))
  const sweep: NoticeEvent[] = covered === null ? [{ key: vaultReadErrorNoticePrefix(root), op: 'resolve', code: 'vault-read-failed', subject: { root } }] : []
  const resolves = (covered ?? []).filter((path) => !failed.has(path)).map((path): NoticeEvent => ({ key: vaultReadErrorNoticeKey(root, path), op: 'resolve', code: 'vault-read-failed', subject: { root, path } }))
  const raises = errors.map((error): NoticeEvent => ({ key: vaultReadErrorNoticeKey(root, error.path), op: 'raise', code: 'vault-read-failed', subject: { root, path: error.path }, cause: error.message }))
  return [...sweep, ...resolves, ...raises]
}

/** A vault's commit health (SD3) as a notice event: a raise while history is not being saved (with the retry schedule while it retries), a resolve once it is. */
export function commitHealthNoticeEvent(root: string, health: VaultCommitHealth): NoticeEvent {
  const base = { key: vaultCommitNoticeKey(root), code: 'vault-commit-failed', subject: { root } } as const
  if (health.state === 'ok') return { ...base, op: 'resolve' }
  const retry = health.state === 'retrying' ? { retry: { attempt: health.attempt, nextAt: health.nextAt } } : {}
  return { ...base, op: 'raise', cause: health.reason, ...retry }
}

/** Opening the vault at `root` settled a restore a kill interrupted and left files aside (S18f): a raise with the leftovers folder as the path and the file count. */
export function restoreLeftoversNoticeEvent(root: string, leftovers: RestoreLeftovers): NoticeEvent {
  return { key: restoreRecoveredNoticeKey(root), op: 'raise', code: 'restore-recovered', subject: { root, path: leftovers.folder }, count: leftovers.count }
}
