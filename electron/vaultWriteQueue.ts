import { deepEqual } from '../src/domain/deepEqual'
import protocol from '../shared/contracts/vault-write-queue/protocol.json' with { type: 'json' }
import { contentRevision } from '../src/domain/contentRevision'
import type { VaultChangeSource } from '../src/domain/types'
import { commitFailureReason, failedCommitHealth, type VaultCommitHealth } from '../src/domain/vaultCommitHealth'
import { checkVaultWritePrecondition, type VaultQueuedTextWriteCondition, type VaultWriteAttribution } from '../src/services/vaultWritePrecondition'
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { serialChain } from '../src/domain/keyedSerial'
import { logElectronError } from './logger'
import { trimTrailingUrlSlash } from '../src/domain/baseUrl'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { nowMs } from '../src/domain/dateKeys'

/**
 * The per-vault write queue (STORE-9, SYNC-3, STORE-2): Electron main's one queue per
 * vault root, shared by every window and every main-side writer. Its rules are the shared
 * protocol `shared/contracts/vault-write-queue/protocol.json` (R1–R11, R9 retired), pinned by the
 * vectors in `cases.json` beside it (electron/vaultWriteQueue.test.ts; the iOS native
 * queue runs the same files). In short:
 * - jobs run one at a time, in submission order (R1);
 * - a file job checks its compare-before-write preconditions when it starts, writes,
 *   returns the new revision, tells every window, and leaves its paths pending (R2, R3);
 * - a batch whose op throws undoes the ops of it that already ran, so it lands whole or
 *   not at all (R11);
 * - pending paths are committed by an `auto` commit job once the queue is idle (R4), by an
 *   explicit `commit`/`snapshot`, or by the `drain` a close or quit submits (R6); a commit
 *   runs between file jobs, never during one, so it never sweeps up a later write (R5);
 * - `migration`, `restore` and each write section of a sync run alone, after the pending
 *   paths are committed (R7); the Mac sync helper writes the vault only inside a `sync` job
 *   main holds for it (`electron/syncHelperQueueHold.ts`), so a window's write waits for the
 *   section and never lands mid-merge, but never for the sync's network exchange;
 * - a failed job fails alone (R8);
 * - only the queue's jobs change the vault, a sync's write sections included: nothing outside
 *   them is noticed or committed (STORE-9, retired R9); a main-side `run` job reports the paths
 *   it wrote itself, as a file job does (R3), and a sync reports its `changedPaths`;
 * - an auto commit or snapshot may be deferred while another writer holds the repo write
 *   lock (R10).
 * Everything that touches the disk or git is an injected effect, so main wires the real
 * file system, git and window broadcast, and the contract test wires an in-memory one.
 */

const vaultWriteQueueAutoCommitDelayMs: number = protocol.autoCommit.delayMs
const vaultWriteQueueAutoCommitMaxDelayMs: number = protocol.autoCommit.maxDelayMs
const vaultWriteQueueLockRetryMs: number = protocol.autoCommit.lockRetryMs

/** The window (webContents id) that submitted a job, or null for main's own writers. */
export type VaultQueueOrigin = number | string | null

/** One file operation. Paths are vault-relative, with `/` separators. */
export type VaultFileOp =
  | ({ type: 'write'; path: string; content: string; expectedRevision?: string; createOnly?: boolean } & VaultWriteAttribution)
  | ({ type: 'writeBinary'; path: string; bytes: Uint8Array } & VaultWriteAttribution)
  /** One line record (a chat message, a log line): the owners put it on a line of its own after a file cut off mid-line (L15). */
  | { type: 'append'; path: string; content: string }
  /** `expectedRevision`: the revision the file must still have to be deleted (a delete decided from its content). */
  | ({ type: 'delete'; path: string; expectedRevision?: string } & VaultWriteAttribution)
  | ({ type: 'move'; from: string; to: string } & VaultWriteAttribution)

type VaultPreconditionFailure = { ok: false; reason: 'changed' | 'exists'; currentRevision: string | null }
type VaultFileOpResult = { ok: true; revision?: string }
type VaultWriteResult = { ok: true; revision: string } | VaultPreconditionFailure
export type VaultBatchResult = { ok: true; results: VaultFileOpResult[] } | (VaultPreconditionFailure & { failedOp: number })
type VaultCommitJobResult = { ok: true; committed: boolean }

type VaultCommitKind = 'auto' | 'commit' | 'snapshot' | 'drain'
/** The jobs that run alone (R7): a restore, and each write section of a sync. */
type VaultExclusiveKind = 'restore' | 'sync'
type VaultQueueJobType = VaultFileOp['type'] | 'batch' | VaultCommitKind | VaultExclusiveKind | 'run'

export type VaultQueueJobInfo = { id: string; type: VaultQueueJobType; origin: VaultQueueOrigin; label?: string }

/** The git work of one commit job. `paths: 'all'` is every dirty path. */
export type VaultCommitRequest = { kind: VaultCommitKind; paths: readonly string[] | 'all'; message?: string }

export type VaultQueueChange = {
  path: string
  event: 'change' | 'unlink'
  /** The revision of the text a `write` op wrote. */
  revision?: string
  /** The file op that made it; absent for a path a `run` job reported (`wrote`). */
  op?: VaultFileOp
  /** How windows see a `run` job's change (default `external`: they re-read the file). */
  source?: VaultChangeSource
  job: VaultQueueJobInfo
}

export type VaultWriteQueueEffects = {
  /** The file's text now, or null when it does not exist; throws when it can't be read (READ-2). */
  readText(path: string): Promise<string | null>
  /** The file's bytes now, or null when nothing is at the path; throws for a folder, a symlink or a file it can't read (SEC-1). A batch keeps them to undo itself (R11). */
  readBytes(path: string): Promise<Uint8Array | null>
  /** Performs one op on disk. A `write` op reaches it only after its precondition passed. */
  apply(op: VaultFileOp, job: VaultQueueJobInfo): Promise<void>
  /**
   * The git work of a commit, under the repo write lock (SYNC-3). Throws on failure.
   * `deferred`: an `auto` or `snapshot` commit skipped while another writer holds the lock (R10).
   */
  commit(request: VaultCommitRequest, job: VaultQueueJobInfo): Promise<{ committed: boolean; deferred?: boolean; keepPending?: readonly string[] }>
  /** Tell every window of the vault (R3). */
  emitChange?(change: VaultQueueChange): void
  /** Paths that are never committed (the app's runtime files) never join the pending set. */
  committable?(path: string): boolean
  onJobStart?(job: VaultQueueJobInfo): void
  /**
   * The typed consumer of every commit outcome (SD3): the health after a commit job succeeded
   * or failed, with the failure itself. Required: a failed commit is never only a log line.
   */
  onCommitHealth(health: VaultCommitHealth, failure?: { job: VaultQueueJobInfo; error: unknown }): void
}

export type VaultWriteQueueScheduler = {
  setTimer(callback: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  now(): number
}

export type VaultWriteQueueOptions = {
  /** Whether this root auto-commits (a vault with git history); false for a standalone file's folder. */
  autoCommit?: boolean | (() => boolean)
  autoCommitDelayMs?: number
  autoCommitMaxDelayMs?: number
  lockRetryMs?: number
  scheduler?: VaultWriteQueueScheduler
}

export type VaultQueueJobContext = {
  job: VaultQueueJobInfo
  /**
   * A path this job wrote (or deleted) itself, outside the queue's file ops: like a file
   * job's (R3) it joins the pending set and goes to every window as a change, so the
   * windows reindex it. `source` is how they see it (default `external`).
   */
  wrote: (path: string, event?: 'change' | 'unlink', source?: VaultChangeSource) => void
  /**
   * Writes a text file as a `write` op of this job: through the queue's own `apply` (main:
   * the durable temp-then-rename writer that refuses a symlinked target, after the text-write
   * invariants), then reported like `wrote`. A main-side writer never writes vault text itself.
   */
  writeText: (path: string, content: string, source?: VaultChangeSource) => Promise<void>
  /** Writes a file's exact bytes as a `writeBinary` op of this job, reported like `writeText` (no text revision). */
  writeBinary: (path: string, bytes: Uint8Array, source?: VaultChangeSource) => Promise<void>
  /** Deletes a file as a `delete` op of this job (an absent file is no error), reported as an unlink. */
  deleteFile: (path: string, source?: VaultChangeSource) => Promise<void>
}

export type VaultWriteQueue = {
  write(op: Omit<Extract<VaultFileOp, { type: 'write' }>, 'type'>, origin?: VaultQueueOrigin, id?: string): Promise<VaultWriteResult>
  writeBinary(path: string, bytes: Uint8Array, origin?: VaultQueueOrigin, id?: string, attribution?: VaultWriteAttribution): Promise<VaultFileOpResult>
  append(path: string, content: string, origin?: VaultQueueOrigin, id?: string): Promise<VaultFileOpResult>
  delete(path: string, origin?: VaultQueueOrigin, id?: string, attribution?: VaultWriteAttribution): Promise<VaultFileOpResult>
  move(from: string, to: string, origin?: VaultQueueOrigin, id?: string): Promise<VaultFileOpResult>
  batch(ops: readonly VaultFileOp[], origin?: VaultQueueOrigin, id?: string): Promise<VaultBatchResult>
  commit(paths: readonly string[] | 'all', message?: string, id?: string): Promise<VaultCommitJobResult>
  snapshot(id?: string): Promise<VaultCommitJobResult>
  /** The close/quit flush: runs after every job submitted before it and commits the pending set (R6). */
  drain(id?: string): Promise<VaultCommitJobResult>
  /**
   * A migration, a restore or one write section of a sync (the Mac sync helper's, held for
   * it by `electron/syncHelperQueueHold.ts`): runs alone, after the pending set is committed (R7).
   */
  exclusive<T>(type: VaultExclusiveKind, run: (job: VaultQueueJobInfo) => Promise<T>, id?: string): Promise<T>
  /** A main-side bulk writer's own job (a clip, a history restore, an agent commit). */
  run<T>(label: string, run: (context: VaultQueueJobContext) => Promise<T>, id?: string): Promise<T>
  pendingPaths(): string[]
  /** Whether the vault's history is being saved (SD3). */
  commitHealth(): VaultCommitHealth
  /** The user's Retry: commits the pending set (or re-runs the failed snapshot) now, with a fresh backoff. */
  retryCommits(): Promise<VaultCommitHealth>
  /** Resolves once every job submitted so far has settled. */
  idle(): Promise<void>
  /**
   * IN10: a vault saved by another Poutine version opens read-only. With a reason, every job
   * submitted from now on throws it (an auto or close commit has nothing to commit and
   * resolves uncommitted); null lifts it.
   */
  refuseWrites(reason: string | null): void
}

const defaultScheduler: VaultWriteQueueScheduler = {
  setTimer(callback, ms) {
    const timer = setTimeout(callback, ms)
    ;(timer as { unref?: () => void }).unref?.()
    return timer
  },
  clearTimer(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>) },
  now: () => nowMs(),
}

/**
 * A file op's path names a file below the queue's root (SEC-1, defence in depth behind main's
 * path trust): vault-relative with `/`, not empty, not the root itself, no `.`/`..` segment,
 * no `.git` segment in any case. Anything else fails the job before it touches the disk.
 */
export function isQueueFilePath(path: unknown): path is string {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') || /^[a-zA-Z]:/u.test(path)) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git')
}

function opPaths(op: VaultFileOp): string[] {
  return op.type === 'move' ? [op.from, op.to] : [op.path]
}

function touchedPaths(op: VaultFileOp): Array<{ path: string; event: 'change' | 'unlink' }> {
  if (op.type === 'delete') return [{ path: op.path, event: 'unlink' }]
  if (op.type === 'move') return [{ path: op.from, event: 'unlink' }, { path: op.to, event: 'change' }]
  return [{ path: op.path, event: 'change' }]
}

function preconditionFailure(op: VaultFileOp, current: string | null): VaultPreconditionFailure | null {
  if (op.type !== 'write' && op.type !== 'delete') return null
  const expected = op.type === 'write' && op.createOnly ? null : op.expectedRevision
  if (expected === undefined) return null
  const check = checkVaultWritePrecondition(current, expected)
  return check.ok ? null : check
}

function needsPrecondition(op: VaultFileOp) {
  return (op.type === 'write' && op.createOnly === true) || ((op.type === 'write' || op.type === 'delete') && op.expectedRevision !== undefined)
}

/**
 * An op that threw after it had changed `paths` (a move that linked its target but could not
 * unlink its source). The queue cannot undo it, so the paths are kept, told and named (R11).
 */
export class VaultOpPartialError extends Error {
  readonly paths: readonly string[]

  constructor(paths: readonly string[], cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'VaultOpPartialError'
    this.paths = paths
  }
}

/** How to put one op's paths back as they were before it ran (R11); `undo: null` cannot (a folder or a symlink). */
type VaultUndoStep = { paths: string[]; undo: VaultFileOp | null }

/** Read before the op runs; null when undoing it is nothing (a delete of a file that is not there). */
async function undoStep(effects: VaultWriteQueueEffects, op: VaultFileOp): Promise<VaultUndoStep | null> {
  if (op.type === 'move') return { paths: [op.from, op.to], undo: { type: 'move', from: op.to, to: op.from } }
  const before = await effects.readBytes(op.path).catch((error: unknown) => {
    logElectronError('vault_write.undo_read_failed', error, { path: op.path })
    return undefined
  })
  if (before === undefined) return { paths: [op.path], undo: null }
  if (before !== null) return { paths: [op.path], undo: { type: 'writeBinary', path: op.path, bytes: before } }
  return op.type === 'delete' ? null : { paths: [op.path], undo: { type: 'delete', path: op.path } }
}

export function createVaultWriteQueue(effects: VaultWriteQueueEffects, options: VaultWriteQueueOptions = {}): VaultWriteQueue {
  const scheduler = options.scheduler ?? defaultScheduler
  const delayMs = options.autoCommitDelayMs ?? vaultWriteQueueAutoCommitDelayMs
  const maxDelayMs = options.autoCommitMaxDelayMs ?? vaultWriteQueueAutoCommitMaxDelayMs
  const lockRetryMs = options.lockRetryMs ?? vaultWriteQueueLockRetryMs
  const autoCommitEnabled = () => typeof options.autoCommit === 'function' ? options.autoCommit() : options.autoCommit !== false
  const committable = (path: string) => effects.committable?.(path) ?? true

  const chain = serialChain()
  let outstanding = 0
  let exclusiveRunning = false
  let autoQueued = false
  let retryBlocked = false
  let timer: unknown = null
  // R10: while a deferred commit waits for its retry, nothing else re-arms the auto commit.
  let retryTimer: unknown = null
  // SD3: the backoff retry after a failed commit, the failures in a row and the health.
  let failureTimer: unknown = null
  let failures = 0
  let failedKind: VaultCommitKind = 'auto'
  // R10: a deferred snapshot is still owed. The auto commit takes only pending paths, and a snapshot's
  // changes (edits made outside the app) are not among them.
  let snapshotOwed = false
  let health: VaultCommitHealth = { state: 'ok' }
  let autoSequence = 0
  let jobSequence = 0
  let writeRefusal: string | null = null
  /** Pending path → when it first joined (R4's max delay). */
  const pending = new Map<string, number>()

  function info(type: VaultQueueJobType, origin: VaultQueueOrigin = null, id?: string, label?: string): VaultQueueJobInfo {
    return { id: id ?? `${label ?? type}#${++jobSequence}`, type, origin, ...(label ? { label } : {}) }
  }

  function cancelTimer() {
    if (timer === null) return
    scheduler.clearTimer(timer)
    timer = null
  }

  /** R4: arm the idle timer, or submit at once when the oldest pending path waited too long. */
  function scheduleAutoCommit() {
    if (pending.size === 0 || retryBlocked || autoQueued || exclusiveRunning || retryTimer !== null || failureTimer !== null || !autoCommitEnabled()) return
    if (outstanding === 0) {
      cancelTimer()
      timer = scheduler.setTimer(() => {
        timer = null
        if (outstanding === 0) submitAutoCommit()
      }, delayMs)
      return
    }
    const oldest = Math.min(...pending.values())
    if (scheduler.now() - oldest >= maxDelayMs) submitAutoCommit()
  }

  function submitAutoCommit() {
    if (pending.size === 0 || autoQueued || retryBlocked) return
    autoQueued = true
    const job = info('auto', null, `auto#${++autoSequence}`)
    void enqueue(async () => {
      autoQueued = false
      return commitWork(job, 'auto', 'all')
    // best-effort: reported through onCommitHealth by commitWork
    }).catch(() => undefined) // reported through onCommitHealth by commitWork
  }

  function setHealth(next: VaultCommitHealth, failure?: { job: VaultQueueJobInfo; error: unknown }) {
    const changed = !deepEqual(next, health)
    health = next
    if (changed || failure) effects.onCommitHealth(next, failure)
  }

  function cancelFailureTimer() {
    if (failureTimer === null) return
    scheduler.clearTimer(failureTimer)
    failureTimer = null
  }

  /** The retry of a failed commit: a snapshot re-runs as a snapshot (its changes may not be pending), anything else as an auto commit. */
  function submitRetry(): Promise<VaultCommitJobResult> {
    const kind: VaultCommitKind = failedKind === 'snapshot' ? 'snapshot' : 'auto'
    const job = info(kind, null, kind === 'auto' ? `auto#${++autoSequence}` : undefined)
    return enqueue(() => commitWork(job, kind, 'all'))
  }

  /** SD3: a commit failed: its paths are pending again; retry with backoff, or give up as `failed`. */
  function commitFailed(job: VaultQueueJobInfo, kind: VaultCommitKind, error: unknown) {
    failures += 1
    failedKind = kind
    const next = failedCommitHealth(failures, commitFailureReason(error), scheduler.now())
    cancelFailureTimer()
    if (next.state === 'retrying') {
      failureTimer = scheduler.setTimer(() => {
        failureTimer = null
        // best-effort: a commit retry's failure is already reported through commit health
        void submitRetry().catch(() => undefined)
      }, next.nextAt - scheduler.now())
    }
    setHealth(next, { job, error })
  }

  function commitSucceeded() {
    failures = 0
    cancelFailureTimer()
    setHealth({ state: 'ok' })
  }

  function retryLater() {
    if (retryTimer !== null) scheduler.clearTimer(retryTimer)
    retryTimer = scheduler.setTimer(() => {
      retryTimer = null
      if (!snapshotOwed) {
        scheduleAutoCommit()
        return
      }
      snapshotOwed = false
      const job = info('snapshot', null)
      // best-effort: reported through onCommitHealth by commitWork
      void enqueue(() => commitWork(job, 'snapshot', 'all')).catch(() => undefined)
    }, lockRetryMs)
  }

  function enqueue<T>(body: () => Promise<T>): Promise<T> {
    const refusal = writeRefusal
    if (refusal !== null) return Promise.reject(new Error(refusal))
    outstanding += 1
    cancelTimer()
    const run = async () => {
      try {
        return await body()
      } finally {
        outstanding -= 1
        scheduleAutoCommit()
      }
    }
    return chain.run(run)
  }

  function addPending(path: string) {
    if (!committable(path) || !autoCommitEnabled()) return
    if (!pending.has(path)) pending.set(path, scheduler.now())
    retryBlocked = false
  }

  /** R5: the git work of one commit job; what it commits leaves the pending set, and comes back if it fails (R8). */
  async function commitWork(job: VaultQueueJobInfo, kind: VaultCommitKind, paths: readonly string[] | 'all', message?: string): Promise<VaultCommitJobResult> {
    effects.onJobStart?.(job)
    const takesPending = kind === 'auto' || kind === 'drain'
    const requestPaths = takesPending ? [...pending.keys()] : paths
    if (takesPending && requestPaths.length === 0) {
      // Nothing left to commit: the history holds every change (a retry after a later commit took them).
      commitSucceeded()
      return { ok: true, committed: false }
    }
    const removed = new Map<string, number>()
    for (const [path, at] of pending) {
      // A snapshot takes every pending path (SY4: one tracked-path policy); the commit hands back what it kept.
      if (kind !== 'snapshot' && requestPaths !== 'all' && !requestPaths.includes(path)) continue
      removed.set(path, at)
    }
    for (const path of removed.keys()) pending.delete(path)
    try {
      const { committed, deferred, keepPending } = await effects.commit({ kind, paths: requestPaths, ...(message ? { message } : {}) }, job)
      if (deferred) {
        for (const [path, at] of removed) if (!pending.has(path)) pending.set(path, at)
        if (kind === 'snapshot') snapshotOwed = true
        retryLater()
      } else if (keepPending) {
        // Held for a pending sync merge, or otherwise not actually committed.
        for (const path of keepPending) {
          const at = removed.get(path)
          if (at !== undefined && !pending.has(path)) pending.set(path, at)
        }
      }
      if (!deferred) commitSucceeded()
      return { ok: true, committed: deferred ? false : committed }
    } catch (error) {
      for (const [path, at] of removed) if (!pending.has(path)) pending.set(path, at)
      retryBlocked = true
      commitFailed(job, kind, error)
      throw error
    }
  }

  /** R2, R3: preconditions first (all of them, for a batch), then every op in order. */
  async function fileWork(job: VaultQueueJobInfo, ops: readonly VaultFileOp[]): Promise<VaultBatchResult> {
    effects.onJobStart?.(job)
    for (const op of ops) {
      const bad = opPaths(op).find((path) => !isQueueFilePath(path))
      if (bad !== undefined) throw new Error(`A vault file op names no file below the vault: ${JSON.stringify(bad)}.`)
    }
    for (const [index, op] of ops.entries()) {
      if (!needsPrecondition(op)) continue
      const failure = preconditionFailure(op, await effects.readText((op as { path: string }).path))
      if (failure) return { ...failure, failedOp: index }
    }
    const results: VaultFileOpResult[] = []
    const changes: VaultQueueChange[] = []
    const undo: VaultUndoStep[] = []
    for (const op of ops) {
      const step = ops.length > 1 ? await undoStep(effects, op) : null
      try {
        await effects.apply(op, job)
      } catch (error) {
        return undoBatch(job, undo, error instanceof VaultOpPartialError ? error.paths : [], error)
      }
      if (step) undo.push(step)
      const revision = op.type === 'write' ? contentRevision(op.content) : undefined
      for (const touched of touchedPaths(op)) changes.push({ ...touched, ...(revision !== undefined && touched.event === 'change' ? { revision } : {}), op, job })
      results.push(revision === undefined ? { ok: true } : { ok: true, revision })
    }
    for (const change of changes) report(change)
    return { ok: true, results }
  }

  function report(change: VaultQueueChange) {
    addPending(change.path)
    effects.emitChange?.(change)
  }

  /**
   * R11: an op of a batch threw, so the ops before it are undone, last first, and the batch
   * fails with the op's error: nothing changed, nothing pending, no change told. A path that
   * can't be put back (or that the failed op itself changed) keeps what the job wrote; then
   * every path the job touched is told once, as it is on disk now, and the error names the
   * paths that stayed.
   */
  async function undone(op: VaultFileOp, job: VaultQueueJobInfo) {
    try {
      await effects.apply(op, job)
      return true
    } catch (error) {
      logElectronError('vault_write.undo_failed', error)
      return false
    }
  }

  async function undoBatch(job: VaultQueueJobInfo, undo: readonly VaultUndoStep[], partial: readonly string[], error: unknown): Promise<never> {
    const stuck = new Set<string>(partial)
    for (const step of [...undo].reverse()) {
      if (step.undo === null || !await undone(step.undo, job)) for (const path of step.paths) stuck.add(path)
    }
    if (stuck.size === 0) throw error
    // Not the per-op events: a later undo may have put back a path an earlier stuck op changed.
    for (const path of new Set([...undo.flatMap((step) => step.paths), ...partial])) {
      report({ path, event: await diskEvent(path), source: 'external', job })
    }
    const message = (error instanceof Error ? error.message : String(error)).replace(/\.?$/u, '.')
    throw new Error(`${message} The job's writes to ${[...stuck].join(', ')} could not be undone.`, { cause: error })
  }

  /** A path's state on disk: absent, or something there (a file, or a folder or link it can't read). */
  async function diskEvent(path: string): Promise<'change' | 'unlink'> {
    return await effects.readBytes(path).catch((error: unknown) => {
      logElectronError('vault_write.disk_read_failed', error, { path })
      return undefined
    }) === null ? 'unlink' : 'change'
  }

  function single(op: VaultFileOp, origin: VaultQueueOrigin = null, id?: string): Promise<VaultFileOpResult | VaultPreconditionFailure> {
    const job = info(op.type, origin, id)
    return enqueue(async () => {
      const result = await fileWork(job, [op])
      if (!result.ok && result.reason === 'changed') return { ok: false as const, reason: 'changed', currentRevision: result.currentRevision }
      if (!result.ok) return { ok: false as const, reason: 'exists', currentRevision: result.currentRevision }
      const [first] = result.results
      if (!first) throw new Error('The write queue returned no result for a single operation.')
      return first
    })
  }

  return {
    async write(op, origin, id) {
      const result = await single({ type: 'write', ...op }, origin, id)
      return result.ok ? { ok: true, revision: result.revision ?? contentRevision(op.content) } : result
    },
    writeBinary: (path, bytes, origin, id, attribution) => single({ type: 'writeBinary', path, bytes, ...attribution }, origin, id) as Promise<VaultFileOpResult>,
    append: (path, content, origin, id) => single({ type: 'append', path, content }, origin, id) as Promise<VaultFileOpResult>,
    delete: (path, origin, id, attribution) => single({ type: 'delete', path, ...attribution }, origin, id) as Promise<VaultFileOpResult>,
    move: (from, to, origin, id) => single({ type: 'move', from, to }, origin, id) as Promise<VaultFileOpResult>,
    batch(ops, origin, id) {
      const job = info('batch', origin ?? null, id)
      return enqueue(() => fileWork(job, ops))
    },
    commit(paths, message, id) {
      const job = info('commit', null, id)
      return enqueue(() => commitWork(job, 'commit', paths, message))
    },
    snapshot(id) {
      const job = info('snapshot', null, id)
      return enqueue(() => commitWork(job, 'snapshot', 'all'))
    },
    drain(id) {
      if (writeRefusal !== null) return Promise.resolve({ ok: true, committed: false })
      const job = info('drain', null, id)
      return enqueue(() => commitWork(job, 'drain', 'all'))
    },
    exclusive(type, run, id) {
      const job = info(type, null, id)
      return enqueue(async () => {
        if (pending.size > 0 && autoCommitEnabled()) {
          const auto = info('auto', null, `auto#${++autoSequence}`)
          // best-effort: reported through onCommitHealth
          await commitWork(auto, 'auto', 'all').catch(() => undefined) // reported through onCommitHealth
        }
        effects.onJobStart?.(job)
        exclusiveRunning = true
        try {
          return await run(job)
        } finally {
          exclusiveRunning = false
          if (type === 'restore') pending.clear()
        }
      })
    },
    run(label, body, id) {
      const job = info('run', null, id, label)
      // One file op of this job: through the queue's own apply, then pending and reported.
      const applyOne = async (op: Extract<VaultFileOp, { type: 'write' | 'writeBinary' | 'delete' }>, source: VaultChangeSource) => {
        if (!isQueueFilePath(op.path)) throw new Error(`A vault file op names no file below the vault: ${JSON.stringify(op.path)}.`)
        await effects.apply(op, job)
        addPending(op.path)
        const event = op.type === 'delete' ? 'unlink' : 'change'
        effects.emitChange?.({ path: op.path, event, ...(op.type === 'write' ? { revision: contentRevision(op.content) } : {}), op, source, job })
      }
      return enqueue(async () => {
        effects.onJobStart?.(job)
        return body({
          job,
          wrote(path, event = 'change', source = 'external') {
            addPending(path)
            effects.emitChange?.({ path, event, source, job })
          },
          writeText: (path, content, source = 'external') => applyOne({ type: 'write', path, content }, source),
          writeBinary: (path, bytes, source = 'external') => applyOne({ type: 'writeBinary', path, bytes }, source),
          deleteFile: (path, source = 'external') => applyOne({ type: 'delete', path }, source),
        })
      })
    },
    pendingPaths: () => [...pending.keys()].sort(compareCodePoints),
    commitHealth: () => health,
    async retryCommits() {
      cancelFailureTimer()
      failures = 0
      retryBlocked = false
      // best-effort: the retry reports through commit health, which this returns
      await submitRetry().catch(() => undefined)
      return health
    },
    idle: () => chain.settled(),
    refuseWrites(reason) {
      writeRefusal = reason
      if (reason !== null) cancelTimer()
    },
  }
}

/** A text write's compare-before-write: the revision the file must still have, or create-if-absent. */
export type VaultTextWriteCondition = VaultQueuedTextWriteCondition

/** Validates the renderer's condition for `vault:queueTextWrite` (SEC-1): anything else is an unconditional write. */
export function vaultTextWriteConditionFromIpc(value: unknown): VaultTextWriteCondition {
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  if (record.createOnly === true) return { createOnly: true }
  if (typeof record.expectedRevision === 'string') return { expectedRevision: record.expectedRevision }
  return {}
}

/** Validates the renderer's write attribution (SEC-1): a run id, or none. Main still checks the
 *  run's window before it takes the write for the agent's (FR87). */
export function vaultWriteAttributionFromIpc(value: unknown): VaultWriteAttribution {
  if (!value || typeof value !== 'object') return {}
  const runId = (value as Record<string, unknown>).agentRunId
  return typeof runId === 'string' && runId.length > 0 && runId.length <= 200 ? { agentRunId: runId } : {}
}

/** The ops the renderer's batch may hold (SEC-1): the shapes a delete operation uses, nothing else. Throws on any other. */
export function vaultBatchOpsFromIpc(value: unknown): Array<Extract<VaultFileOp, { type: 'write' | 'move' | 'delete' }>> {
  if (!Array.isArray(value) || value.length === 0) throw new Error('A vault batch needs at least one op.')
  return value.map((raw: unknown) => {
    const op = (raw ?? {}) as Record<string, unknown>
    const attribution = vaultWriteAttributionFromIpc(op)
    if (op.type === 'move' && typeof op.from === 'string' && typeof op.to === 'string') return { type: 'move', from: op.from, to: op.to, ...attribution }
    if (op.type === 'delete' && typeof op.path === 'string') return { type: 'delete', path: op.path, ...attribution }
    if (op.type === 'write' && typeof op.path === 'string' && typeof op.content === 'string') return { type: 'write', path: op.path, content: op.content, ...(op.createOnly === true ? { createOnly: true } : {}), ...attribution }
    throw new Error('A vault batch op has the wrong shape.')
  })
}

/** The run id a file op was tagged with (write, binary write, delete or move). */
export function vaultOpAgentRunId(op: VaultFileOp | undefined): string | undefined {
  return op && 'agentRunId' in op ? op.agentRunId : undefined
}

/** One folder, one key: Windows spells it `C:\\Vault` and `C:/Vault` (PORT-1). */
function rootKey(root: string) {
  return canonicalVaultRoot(root) || root
}

/** One queue per vault root, created on first use (R1). */
export function createVaultWriteQueueRegistry(create: (root: string) => VaultWriteQueue) {
  const queues = new Map<string, { root: string; queue: VaultWriteQueue }>()
  return {
    for(root: string): VaultWriteQueue {
      const key = rootKey(root)
      let entry = queues.get(key)
      if (!entry) {
        // The queue works with the first spelling it was asked for, without a trailing slash.
        const spelled = trimTrailingUrlSlash(root) || root
        entry = { root: spelled, queue: create(spelled) }
        queues.set(key, entry)
      }
      return entry.queue
    },
    existing(root: string): VaultWriteQueue | undefined {
      return queues.get(rootKey(root))?.queue
    },
    roots: () => [...queues.values()].map((entry) => entry.root),
  }
}

/**
 * The source a window sees for a queue write (R3, STORE-2): the window that submitted it
 * already applied it (`local-ui`, which it ignores); every other window re-reads the file,
 * as for any change made outside it.
 */
export function vaultChangeSourceForWindow(source: VaultChangeSource, origin: VaultQueueOrigin, windowId: number | string): VaultChangeSource {
  if (source !== 'local-ui' || origin === null) return source
  return origin === windowId ? 'local-ui' : 'external'
}
