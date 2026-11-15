/**
 * The read-model client ↔ device index protocol (READ-6, READ-7), one definition for every
 * transport and both owners: a window's MessagePort into the desktop's index service
 * (`servicePortTransport.ts`), a web view's `poutine-index:` scheme fetches into the iOS owner
 * and the browser harness's fetch endpoint (`schemeFetchTransport.ts`, which speaks these same
 * messages over fetch). One message per read-model OPERATION, never one per SQL statement.
 * Answers travel packed (`wireValues.ts`). No dependencies.
 */

/** One vault id, or the set a read covers (the read model's `VaultScope`). */
export type IndexScope = string | readonly string[]

/** What changed: an object (`id`), a whole kind or meta kind (`embedding`), or `*` (the vault's whole index: a rebuild, a vault becoming readable). */
export type IndexChangedObject = { kind: string; id?: string }

/**
 * A field of a changed object whose value the batch changed, as the index held it before and
 * after (the writer reports the fields `reportedTransitionFields` names): what a window needs
 * to react to a change it did not make (a task's status projected into closed notes) without
 * reading the index before the batch.
 */
export type IndexFieldTransition = { kind: string; id: string; field: string; before: string; after: string }

/** What made a write batch: a queue write, a sync report, a vault-open catch-up, a rebuild, a queue commit's paths no batch read (`commit`). */
export type IndexWriteSource = 'queue' | 'sync' | 'catch-up' | 'rebuild' | 'commit'

/** After a write batch that changed rows: what changed, and the vault's new index version. */
export type IndexChangedEvent = {
  vaultId: string
  indexVersion: number
  changed: IndexChangedObject[]
  source?: IndexWriteSource | 'store'
  transitions?: IndexFieldTransition[]
}

/**
 * `unavailable`: a vault of the read's scope has no built index in the file yet (never opened,
 * still building, or refused as a copy): the read answers unavailable (READ-2, READ-5), never
 * an empty answer.
 * `timeout`: the read ran past the owner's read budget (a runaway query was cut).
 * `failed`: a service command threw a code this list does not name.
 */
export type IndexReadReason =
  | 'cancelled'
  | 'unknown-op'
  | 'scope'
  | 'read-failed'
  | 'closed'
  | 'unavailable'
  | 'timeout'
  | 'failed'
export type IndexReadOutcome = { ok: true; value: unknown } | { ok: false; reason: IndexReadReason }

/** A failed read, one literal per reason (R14). */
export function indexReadFailure(reason: IndexReadReason): Extract<IndexReadOutcome, { ok: false }> {
  switch (reason) {
    case 'cancelled':
      return { ok: false, reason: 'cancelled' }
    case 'unknown-op':
      return { ok: false, reason: 'unknown-op' }
    case 'scope':
      return { ok: false, reason: 'scope' }
    case 'read-failed':
      return { ok: false, reason: 'read-failed' }
    case 'closed':
      return { ok: false, reason: 'closed' }
    case 'unavailable':
      return { ok: false, reason: 'unavailable' }
    case 'timeout':
      return { ok: false, reason: 'timeout' }
    case 'failed':
      return { ok: false, reason: 'failed' }
  }
}

/** The sentence a failed read shows. */
export function indexReadMessage(reason: IndexReadReason): string {
  switch (reason) {
    case 'cancelled':
      return 'A newer read replaced this one, or it was cancelled.'
    case 'unknown-op':
      return 'That index read is not a known operation.'
    case 'scope':
      return 'This window cannot read that vault.'
    case 'read-failed':
      return 'The index read failed.'
    case 'closed':
      return 'The index service is shutting down.'
    case 'unavailable':
      return 'The device index has no built index for that vault yet.'
    case 'timeout':
      return 'The read ran past its budget.'
    case 'failed':
      return 'The index request failed.'
  }
}

/** A code this protocol names, or `failed` for anything else. */
export function indexReadReasonFrom(code: unknown): IndexReadReason {
  switch (code) {
    case 'cancelled':
      return 'cancelled'
    case 'unknown-op':
      return 'unknown-op'
    case 'scope':
      return 'scope'
    case 'read-failed':
      return 'read-failed'
    case 'closed':
      return 'closed'
    case 'unavailable':
      return 'unavailable'
    case 'timeout':
      return 'timeout'
    case 'failed':
      return 'failed'
    default:
      return 'failed'
  }
}

/**
 * A window's write to the owner's app-local stores (never the vault index): model usage
 * telemetry (the versioned usage store) and the semantic-search vectors the window computed
 * (`embeddings.sqlite`, keyed by vault). Neither is derived from vault files (STORE-1),
 * so a window may send them; the owner's writer applies them in order with its index batches.
 */
export type DeviceIndexStoreCommand =
  | { kind: 'log-usage'; vaultId: string; record: Record<string, unknown> }
  | { kind: 'embeddings-upsert'; vaultId: string; model: string; rows: Array<{ kind: string; id: string; sourceHash: string; vectors: number[][] }> }
  | { kind: 'embeddings-prune'; vaultId: string }
  | { kind: 'embeddings-clear'; vaultId: string }

/**
 * A window's request. `supersedes`: a key (a list panel's query slot); a newer read with the
 * same key from the same client cancels the older one (queued: never runs; running: its answer
 * is dropped).
 */
export type IndexPortRequest =
  | { type: 'read'; id: number; op: string; args: unknown; scope: IndexScope; supersedes?: string }
  | { type: 'store'; id: number; command: DeviceIndexStoreCommand }
  | { type: 'cancel'; id: number }
  | { type: 'subscribe' }
  | { type: 'unsubscribe' }

export type IndexPortMessage =
  | ({ type: 'result'; id: number } & IndexReadOutcome)
  | ({ type: 'changed' } & IndexChangedEvent)

/** What a transport needs of a port into the owner (a MessagePort, or the scheme fetch port). */
export type ServicePortLike = {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  start?(): void
  close(): void
}
