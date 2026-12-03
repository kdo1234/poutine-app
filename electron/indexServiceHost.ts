import { changesExceptPending, type VaultChangesSince, type VaultCommitChanges } from './vaultGitCatchUp'
import type { VaultIndexChange } from '../src/services/deviceIndex/vaultIndexFiles'
import { errorMessage, abortError, followAbort, withTimeout } from '../src/domain/errors'
import { serialByKey } from '../src/domain/keyedSerial'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { vaultIdForPath } from '../src/domain/vaultPathIdentity'
import { vaultRelativeIndexPath } from '../src/services/readModel/indexPaths'
import type { DeviceIndexIndexed } from '../src/platform/vaultPlatformTypes'
import { readErrorNoticeEvents, type NoticeEvent } from '../src/platform/noticeChannel'
import type { IndexChangedEvent, IndexServiceCommand, IndexServiceEvent, IndexServiceStart, IndexServiceStats, IndexWriteResult, OpenVaultResult } from '../src/services/deviceIndex/protocol'
import { indexReadMessage } from '../src/services/readModel/client/indexWireProtocol'
import { killTree, type ProcessSupervisorDeps } from './processSupervisor'
import { hostPlatform } from './platform/host'
import { logPerfEvent, logServicePerf } from './perfLog'

/**
 * Electron main's side of the device index service (`electron/indexService/`): it forks the
 * service (lazily, on the first vault it indexes, so app startup never waits for it), and
 * tells it what changed — with no window involved:
 * (a) every change event of a vault's write queue (`vaultWriteQueue.ts`), coalesced per vault
 *     into one batch per turn of the event loop, and each queue commit (`committed`: the
 *     commit's git diff from the recorded commit, a job of the vault's write queue; the paths
 *     no batch read yet, a snapshot's outside edits, are read before the commit is recorded:
 *     STORE-11);
 * (b) a sync's report of what it changed (the LAN helper's `sync_complete.changedPaths`, a
 *     conflict resolution's object), also with every window closed;
 * (c) when it first opens a vault: a catch-up that runs as a job of the vault's write queue
 *     (`vaultGitCatchUp.ts`: the git diff from the commit the index records to HEAD, not the
 *     queue's uncommitted paths), or a full rebuild of the vault when it records no commit.
 * Every message for one vault goes through one chain, in order, so a commit is never
 * reported before the writes it holds. The service's change broadcasts reach `onChanged`.
 * Windows get a MessagePort each (`connectPort`): every window's read model reads the index
 * through it, only for the vaults main bound the port to (`setPortVaults`, SEC-1).
 */

export type UtilityProcessLike = {
  postMessage(message: unknown, transfer?: unknown[]): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  readonly pid: number | undefined
}

export type IndexServiceHostDeps = {
  /** Stops the service by pid. Defaults to `stopIndexProcess`. */
  stopProcess?: (pid: number) => Promise<void>
  fork(): UtilityProcessLike
  /** The service's start message (where the index files live). */
  start(): IndexServiceStart
  /** The key the vault at `root` is indexed under (`vaultKeyForRoot`). */
  vaultIdForRoot(root: string): Promise<string>
  /** The vault-open catch-up, as a job of the vault's write queue. */
  changesSince(root: string, since: string | null): Promise<VaultChangesSince>
  /** What a queue commit changed from `from` to `head`, with the queue's uncommitted paths: a job of the vault's write queue. */
  commitChanges(root: string, from: string, head: string): Promise<VaultCommitChanges>
  /** Whether `root` is a vault this process indexes (a mounted or trusted vault root). */
  isVaultRoot(root: string): boolean
  log(level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>): void
}

export type VaultState =
  | { status: 'opening'; vaultId: string; ready: Promise<VaultState> }
  | { status: 'open'; vaultId: string }
  | { status: 'refused'; vaultId: string; existingRoot: string; message: string }
  | { status: 'failed'; vaultId: string; message: string }

/** What a window learns when it asks for a vault (`vaultReady`): built and caught up, or why not. */
/** A vault file the index could not read (vault-relative `/` path): it keeps its previous rows. */
type IndexServiceReadError = { path: string; message: string }

export type IndexServiceVaultReady =
  | { ok: true; vaultId: string; readErrors: IndexServiceReadError[] }
  | { ok: false; code: 'vault-root-conflict'; vaultId: string; existingRoot: string }
  | { ok: false; code: 'not-a-vault' | 'failed'; message: string }

const settingsPath = 'settings/settings.yaml'

/** One folder is one index, for `C:\Vault` and `C:/Vault` alike (PORT-1). */
function rootKey(root: string): string {
  return canonicalVaultRoot(root) || root
}

type WithoutRequestId<T> = T extends unknown ? Omit<T, 'requestId'> : never
/** The commands the service replies to (they carry a request id, optional or not). */
type RepliedCommand<T = IndexServiceCommand> = T extends unknown ? ('requestId' extends keyof T ? T : never) : never

/**
 * Ends the service process: TERM, grace, KILL on macOS and Linux. Windows has no TERM and a utility
 * process has no stdin to close, so nothing would ask it to end during the grace: it is ended at once,
 * after the shutdown request already waited for its writes. The grace cost 5 s of every Windows quit.
 */
export function stopIndexProcess(pid: number, deps: ProcessSupervisorDeps = {}): Promise<void> {
  return killTree(pid, (deps.platform ?? hostPlatform()) === 'win32' ? { ...deps, killGraceMs: 0 } : deps)
}

export function createIndexServiceHost(deps: IndexServiceHostDeps) {
  let child: UtilityProcessLike | null = null
  let nextRequestId = 1
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  const vaults = new Map<string, VaultState>()
  const chains = serialByKey()
  const queued = new Map<string, Map<string, string>>()
  // The spelling that queued each folder, so a drain still hands the writer that path.
  const queuedRoots = new Map<string, string>()
  const changedListeners = new Set<(event: IndexChangedEvent) => void>()
  const readErrorListeners = new Set<(events: NoticeEvent[]) => void>()
  const readyListeners = new Set<(event: Extract<IndexServiceEvent, { type: 'ready' }>) => void>()
  const exitListeners = new Set<(code: number) => void>()
  const forwardedPaths: Record<string, Record<string, number>> = {}
  // Per vault root: the commit the service has the vault indexed up to (from its replies), and
  // the last batch's version, so a window can wait until its own write is readable.
  const indexedCommits = new Map<string, string | null>()
  const lastIndexed = new Map<string, DeviceIndexIndexed>()
  // Per vault root: the files the index could not read, by vault-relative path (a rebuild
  // reports them all again; a batch clears the paths it read and adds what it could not).
  const readErrors = new Map<string, Map<string, string>>()
  const builtOnce = new Set<string>()
  let disposed = false

  /** The cached id is not the id on disk. The next open answers the id the folder carries (READ-6). */
  function dropCachedIdentity(key: string) {
    vaults.delete(key)
    builtOnce.delete(key)
    lastIndexed.delete(key)
    indexedCommits.delete(key)
  }

  function onEvent(message: unknown) {
    const event = message as IndexServiceEvent
    if (event.type === 'reply') {
      const waiter = pending.get(event.requestId)
      if (!waiter) return
      pending.delete(event.requestId)
      if (event.ok) waiter.resolve(event.value)
      else waiter.reject(Object.assign(new Error(indexReadMessage(event.reason)), { code: event.reason }))
    } else if (event.type === 'changed') {
      for (const listener of changedListeners) listener({ vaultId: event.vaultId, indexVersion: event.indexVersion, changed: event.changed })
    } else if (event.type === 'ready') {
      deps.log('info', 'index_service.ready', { file: event.file, readFile: event.readFile, pendingVaults: event.pendingVaults.length })
      for (const listener of readyListeners) listener(event)
      void rebuildPendingVaults(event.pendingVaults)
    } else if (event.type === 'log') {
      if (!logServicePerf(event.event, event.details)) deps.log(event.level, event.event, event.details)
    } else if (event.type === 'switched') {
      deps.log('info', 'index_service.switched', { file: event.file })
    }
  }

  const stopProcess = deps.stopProcess ?? ((pid: number) => stopIndexProcess(pid))
  async function stopService(utility: UtilityProcessLike) {
    if (utility.pid != null) await stopProcess(utility.pid)
  }

  function service(): UtilityProcessLike {
    if (disposed) throw new Error('The index service host is disposed.')
    if (child) return child
    const forked = deps.fork()
    child = forked
    forked.on('message', onEvent)
    forked.on('exit', (code) => {
      if (child !== forked) return
      child = null
      // A restarted service catches every vault up again from its recorded commit.
      vaults.clear()
      builtOnce.clear()
      indexedCommits.clear()
      const error = new Error(`The index service exited (${code}).`)
      for (const waiter of pending.values()) waiter.reject(error)
      pending.clear()
      if (!disposed) {
        deps.log('warn', 'index_service.exited', { code })
        for (const listener of exitListeners) listener(code)
      }
    })
    forked.postMessage(deps.start())
    return forked
  }

  function send(command: IndexServiceCommand, transfer?: unknown[]) {
    service().postMessage(command, transfer)
  }

  function request<T>(command: WithoutRequestId<RepliedCommand>, signal?: AbortSignal): Promise<T> {
    const requestId = nextRequestId++
    let stopFollow: () => void = () => undefined
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const finish = (settle: () => void) => {
        if (settled) return
        settled = true
        stopFollow()
        pending.delete(requestId)
        settle()
      }
      const fail = (error: Error) => finish(() => reject(error))
      pending.set(requestId, {
        resolve: (value) => finish(() => resolve(value as T)),
        reject: fail,
      })
      if (signal) {
        const followed = followAbort(signal, () => fail(abortError()))
        stopFollow = followed.stop
        // Already aborted: the waiter was dropped. Do not send.
        if (settled) return
      }
      try {
        send({ ...command, requestId })
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** Runs `step` after every earlier step for `root` (one ordered chain per vault). */
  function chain<T>(root: string, step: () => Promise<T>): Promise<T> {
    return chains.run(rootKey(root), step)
  }

  /** `readPaths`: the vault-relative paths the batch read (none for a rebuild, which read every file). */
  function noteWrite(root: string, result: IndexWriteResult, readPaths: readonly string[] | null = null) {
    const key = rootKey(root)
    indexedCommits.set(key, result.indexedCommit)
    // A batch that changed nothing (a save's commit, which reads no path the queue's batch did
    // not) leaves the vault at the version of the last batch that did: keep reporting that
    // batch, so a window waiting for its save still waits for that version's broadcast.
    const previous = lastIndexed.get(key)
    const keepsVersion = result.changed.length === 0 && previous?.vaultId === result.vaultId && previous.indexVersion === result.indexVersion
    lastIndexed.set(key, keepsVersion ? previous : { vaultId: result.vaultId, indexVersion: result.indexVersion, changed: result.changed.length })
    const before = readErrors.get(key) ?? new Map<string, string>()
    const errors = readPaths === null ? new Map<string, string>() : new Map(before)
    for (const path of readPaths ?? []) errors.delete(path)
    const batchErrors = result.errors.map((error) => ({ path: vaultRelativeIndexPath(root, error.path), message: error.message }))
    for (const error of batchErrors) errors.set(error.path, error.message)
    readErrors.set(key, errors)
    // A file a sync made unreadable (or readable again) reaches every window of the vault live,
    // not at the next boot: only a batch that adds an error or clears one says anything.
    const clearedSome = [...before.keys()].some((path) => !errors.has(path))
    if (batchErrors.length > 0 || clearedSome) {
      const events = readErrorNoticeEvents(root, readPaths ?? [...before.keys()], batchErrors)
      for (const listener of readErrorListeners) listener(events)
    }
    return result
  }

  /**
   * Brings the vault up to HEAD from the commit it is indexed up to: the paths committed between
   * them as one batch that records HEAD, or a full rebuild when the index records no commit the
   * repo knows. Awaited: a vault's first build is what makes it answer reads.
   * `alreadyIndexed`: paths the batch just before read (a sync's report): not read again.
   * `reread`: paths that batch failed to read. They are read again even when HEAD did not
   * move and the git diff is empty. Pending paths are the queue's uncommitted writes: its
   * batch reads them, so this one does not, and they stay read for the commit that later
   * stages them (a window write between a sync report and this catch-up is read once).
   * The head recorded is the catch-up diff's head, never a head taken from the sync apply.
   */
  /** The rebuild request alone. A catch-up that uses it logs `perf.catch_up` as well. */
  async function rebuildVault(vaultId: string, root: string, head: string | null): Promise<IndexWriteResult> {
    const startedAt = performance.now()
    let counts: Record<string, number> | undefined
    try {
      const result = await request<IndexWriteResult>({ type: 'rebuild', vaultId, root, head })
      counts = { readCount: result.read, deletedCount: result.deleted, changedCount: result.changed.length }
      return result
    } finally {
      logPerfEvent('perf.index_rebuild', { durationMs: performance.now() - startedAt, counts })
    }
  }

  async function catchUp(root: string, vaultId: string, since: string | null, alreadyIndexed: ReadonlySet<string> = new Set(), reread: readonly string[] = []) {
    const startedAt = performance.now()
    let readCount = 0
    let deletedCount = 0
    try {
      const diff = await deps.changesSince(root, since)
      if (diff.changes === null) {
        const result = await rebuildVault(vaultId, root, diff.head)
        noteWrite(root, result)
        readCount = result.read
        deletedCount = result.deleted
      } else {
        const pending = diff.pending ?? []
        const seen = new Set(diff.changes.map((change) => change.path))
        const kept = changesExceptPending(diff.changes, pending)
        const changes = [
          ...kept.filter((change) => !alreadyIndexed.has(change.path)),
          ...changesExceptPending(reread.filter((path) => !alreadyIndexed.has(path) && !seen.has(path)).map((path) => ({ path, status: 'M' })), pending),
        ]
        if (changes.length > 0 || (diff.head && diff.head !== since) || !builtOnce.has(rootKey(root))) {
          const covered = changesExceptPending(diff.changes.filter((change) => alreadyIndexed.has(change.path)), pending).map((change) => change.path)
          try {
            const result = noteWrite(root, await request<IndexWriteResult>({ type: 'apply', vaultId, root, changes, head: diff.head, source: 'catch-up', covered }), changes.map((change) => change.path))
            readCount = result.read
            deletedCount = result.deleted
          } catch (error) {
            // An apply that throws (PF3) would leave the vault `failed` for good: read every file again instead.
            deps.log('warn', 'index_service.catch_up_apply_failed', { root, changes: changes.length, message: error instanceof Error ? error.name : 'apply failed' })
            const result = await rebuildVault(vaultId, root, diff.head)
            noteWrite(root, result)
            readCount = result.read
            deletedCount = result.deleted
          }
        }
      }
      builtOnce.add(rootKey(root))
    } finally {
      logPerfEvent('perf.catch_up', { durationMs: performance.now() - startedAt, counts: { readCount, deletedCount } })
    }
  }

  async function openVault(root: string, vaultId: string): Promise<VaultState> {
    const opened = await request<OpenVaultResult>({ type: 'open-vault', vaultId, root })
    if (!opened.ok) {
      deps.log('warn', 'index_service.vault_root_conflict', { vaultId, root, existingRoot: opened.existingRoot })
      return { status: 'refused', vaultId, existingRoot: opened.existingRoot, message: opened.message }
    }
    if (opened.moved) deps.log('info', 'index_service.vault_moved', { vaultId, from: opened.moved.from, to: root })
    indexedCommits.set(rootKey(root), opened.indexedCommit)
    await catchUp(root, vaultId, opened.indexedCommit)
    return { status: 'open', vaultId }
  }

  /** The vault's state, opening it (and catching it up) first when the service does not hold it yet. */
  async function ensureVault(root: string): Promise<VaultState | null> {
    const key = rootKey(root)
    if (!deps.isVaultRoot(root)) return null
    const current = vaults.get(key)
    if (current?.status === 'opening') return current.ready
    if (current?.status === 'open') {
      const stamped = await deps.vaultIdForRoot(root)
      // Only an unstamped open is healed here. A failed settings read looks unstamped, and
      // must not replace a durable id with the path id. A new durable id still arrives as a
      // settings change (READ-6).
      if (stamped === current.vaultId || current.vaultId !== vaultIdForPath(root)) return current
      dropCachedIdentity(key)
    } else if (current) {
      return current
    }
    const vaultId = await deps.vaultIdForRoot(root)
    const again = vaults.get(key)
    if (again) return again.status === 'opening' ? again.ready : again
    const ready = (async () => {
      const state = await openVault(root, vaultId).catch((error: unknown): VaultState => {
        const message = errorMessage(error)
        deps.log('error', 'index_service.open_vault_failed', { root, message })
        return { status: 'failed', vaultId, message }
      })
      if (vaults.get(key)?.status === 'opening') vaults.set(key, state)
      // A failed open is retried on the vault's next change.
      if (state.status === 'failed') vaults.delete(key)
      return state
    })()
    vaults.set(key, { status: 'opening', vaultId, ready })
    return ready
  }

  /** Main's older-version file named these vaults: build each in the new file (or say it can't). */
  async function rebuildPendingVaults(list: ReadonlyArray<{ vaultId: string; root: string }>) {
    for (const vault of list) {
      const state = deps.isVaultRoot(vault.root) ? await chain(vault.root, () => ensureVault(vault.root)).catch((error: unknown) => {
        deps.log('error', 'index_service.pending_vault_failed', { root: vault.root, vaultId: vault.vaultId, message: errorMessage(error) })
        return null
      }) : null
      if (!state || state.status !== 'open' || state.vaultId !== vault.vaultId) send({ type: 'skip-vault', vaultId: vault.vaultId })
    }
  }

  function flush(root: string) {
    const key = rootKey(root)
    const changes = queued.get(key)
    if (!changes || changes.size === 0) return Promise.resolve()
    queued.delete(key)
    return chain(root, async () => {
      // The vault's own identity changed (a copy given its own id): it is indexed under the new one.
      if (changes.has(settingsPath)) {
        const state = vaults.get(key)
        if (state && state.status !== 'opening' && state.vaultId !== await deps.vaultIdForRoot(root)) dropCachedIdentity(key)
      }
      const state = await ensureVault(root)
      if (!state || state.status !== 'open') return
      const list = [...changes].map(([path, status]) => ({ path, status }))
      const counts = (forwardedPaths[state.vaultId] ??= {})
      for (const change of list) counts[change.path] = (counts[change.path] ?? 0) + 1
      noteWrite(root, await request<IndexWriteResult>({ type: 'apply', vaultId: state.vaultId, root, changes: list, source: 'queue' }), list.map((change) => change.path))
    })
  }

  return {
    /** A window opened (mounted) the vault: the service indexes it from now on. */
    vaultOpened(root: string): Promise<VaultState | null> {
      return chain(root, () => ensureVault(root))
    },
    /**
     * A window waits for its vault: opened in the service, built and caught up to HEAD (its
     * reads are served from then on), or refused as a copy (the copied-vault flow).
     */
    async vaultReady(root: string): Promise<IndexServiceVaultReady> {
      if (!deps.isVaultRoot(root)) return { ok: false, code: 'not-a-vault', message: `${root} is not an open vault.` }
      const state = await chain(root, () => ensureVault(root)).catch((error: unknown): VaultState => ({ status: 'failed', vaultId: '', message: errorMessage(error) }))
      if (!state) return { ok: false, code: 'not-a-vault', message: `${root} is not an open vault.` }
      if (state.status === 'refused') return { ok: false, code: 'vault-root-conflict', vaultId: state.vaultId, existingRoot: state.existingRoot }
      if (state.status === 'open') return { ok: true, vaultId: state.vaultId, readErrors: [...(readErrors.get(rootKey(root)) ?? [])].map(([path, message]) => ({ path, message })) }
      return { ok: false, code: 'failed', message: state.status === 'failed' ? state.message : 'The vault is still opening.' }
    },
    /**
     * Every write the vault's queue reported so far is indexed (read-your-writes for the window
     * that made it): flushes the coalesced changes and waits for the vault's chain.
     */
    async indexed(root: string): Promise<DeviceIndexIndexed | null> {
      if (!deps.isVaultRoot(root)) return null
      await flush(root)
      await chains.settled(rootKey(root))
      return lastIndexed.get(rootKey(root)) ?? null
    },
    /**
     * The device no longer knows the vault at `root` (it left the vault registry, or its trust
     * was revoked; never a window's unmount): after the vault's queued writes and chain, the
     * service deletes every row indexed from that folder, and the host forgets its state, so a
     * later mount opens and builds it afresh. Resolves with the vault ids whose rows went.
     */
    forgetVault(root: string): Promise<string[]> {
      const key = rootKey(root)
      queued.delete(key)
      queuedRoots.delete(key)
      return chain(root, async () => {
        const { forgotten } = await request<{ root: string; forgotten: string[] }>({ type: 'forget-vault', root })
        vaults.delete(key)
        lastIndexed.delete(key)
        indexedCommits.delete(key)
        readErrors.delete(key)
        builtOnce.delete(key)
        return forgotten
      })
    },
    /** The explicit "Rebuild index" of a vault: every file read again, HEAD recorded. */
    rebuild(root: string): Promise<DeviceIndexIndexed | null> {
      if (!deps.isVaultRoot(root)) return Promise.reject(new Error(`${root} is not an open vault.`))
      return (async () => {
        await flush(root)
        return chain(root, async () => {
          const state = await ensureVault(root)
          if (!state || state.status !== 'open') {
            const message = state?.status === 'failed' || state?.status === 'refused'
              ? state.message
              : 'The search index could not be rebuilt.'
            throw new Error(message)
          }
          const head = (await deps.changesSince(root, null)).head
          noteWrite(root, await rebuildVault(state.vaultId, root, head))
          const indexed = lastIndexed.get(rootKey(root))
          if (!indexed) throw new Error('The search index could not be rebuilt.')
          return indexed
        })
      })()
    },
    /** (a) One change event of the vault's write queue (`path` vault-relative, `/` separators). */
    queueChanged(root: string, path: string, event: 'change' | 'unlink') {
      if (!deps.isVaultRoot(root)) return
      const key = rootKey(root)
      if (!queuedRoots.has(key)) queuedRoots.set(key, root)
      let changes = queued.get(key)
      if (!changes) {
        changes = new Map()
        queued.set(key, changes)
        setImmediate(() => { void flush(root).catch((error: unknown) => deps.log('warn', 'index_service.forward_failed', { root, message: String(error) })) })
      }
      changes.set(path, event === 'unlink' ? 'D' : 'M')
    },
    /**
     * (a) A queue commit made `head` on top of `parent` (after the writes it holds were
     * forwarded). The commit may hold more than the queue's writes (a snapshot commits every
     * dirty path, edits other apps made included: STORE-11), so the vault is caught up by git
     * from the commit it is recorded at (`parent`, normally; an older one when an earlier
     * commit could not be recorded) to `head`: the writer reads the changed paths no batch read
     * yet (none, for a normal save) and records `head` with them. When git can't say, nothing
     * is recorded: the next commit or catch-up diffs from the recorded commit.
     */
    queueCommitted(root: string, parent: string | null, head: string) {
      if (!deps.isVaultRoot(root)) return Promise.resolve()
      return (async () => {
        await flush(root)
        return chain(root, async () => {
          const state = vaults.get(rootKey(root))
          if (state?.status !== 'open') return
          const from = indexedCommits.get(rootKey(root)) ?? null
          if (from === head) return
          if (!from) {
            // No build commit is known (the index was built before the vault had a commit): the
            // vault is read in full once, which records HEAD, so later commits diff from it.
            await catchUp(root, state.vaultId, null)
            return
          }
          const diff = await deps.commitChanges(root, from, head).catch((error: unknown) => {
            deps.log('warn', 'index_service.commit_diff_failed', { root, message: errorMessage(error) })
            return null
          })
          if (!diff) return
          if (!diff.changes) {
            deps.log('warn', 'index_service.commit_diff_failed', { root, from, parent, head })
            return
          }
          noteWrite(root, await request<IndexWriteResult>({ type: 'committed', vaultId: state.vaultId, root, from, head, changes: diff.changes, pending: diff.pending }), diff.changes.map((change) => change.path))
        })
      })()
    },
    /** (b) A sync's report of the paths it changed in the vault at `root`. */
    syncChanged(root: string, changes: readonly VaultIndexChange[]) {
      if (!deps.isVaultRoot(root) || changes.length === 0) return Promise.resolve()
      return (async () => {
        await flush(root)
        return chain(root, async () => {
          const state = await ensureVault(root)
          if (!state || state.status !== 'open') return
          const result = noteWrite(root, await request<IndexWriteResult>({ type: 'apply', vaultId: state.vaultId, root, changes: [...changes], source: 'sync' }), changes.map((change) => change.path))
          // A path whose read failed keeps its old row. Catch-up reads it again; the writer
          // records HEAD only when that re-read's own errors are empty.
          const failed = new Set(result.errors.map((error) => vaultRelativeIndexPath(root, error.path)))
          const indexed = changes.map((change) => vaultRelativeIndexPath(root, change.path)).filter((path) => !failed.has(path))
          await catchUp(root, state.vaultId, indexedCommits.get(rootKey(root)) ?? null, new Set(indexed), [...failed])
        })
      })()
    },
    /**
     * The folder the index already holds `vaultId` from, when `root` (a folder carrying that id)
     * is a copy of it — the copied-vault flow's answer (`CopiedVaultError`). Null otherwise.
     */
    async copiedVaultOriginal(vaultId: string, root: string): Promise<string | null> {
      const state = await chain(root, () => ensureVault(root)).catch((error: unknown) => {
        deps.log('error', 'index_service.copied_vault_check_failed', { root, message: errorMessage(error) })
        return null
      })
      return state?.status === 'refused' && state.vaultId === vaultId ? state.existingRoot : null
    },
    /**
     * Hands the service one end of a new channel for a window (the other end goes to the window),
     * bound to the vaults that window has mounted (SEC-1: it reads only those).
     */
    connectPort(portId: string, servicePort: unknown, vaultIds: readonly string[]) {
      send({ type: 'connect', portId, vaultIds: [...vaultIds] }, [servicePort])
    },
    /** The vaults a window's port may read from now on; resolves once the service holds them. */
    async setPortVaults(portId: string, vaultIds: readonly string[]): Promise<void> {
      if (!child) return
      await request({ type: 'port-vaults', portId, vaultIds: [...vaultIds] })
    },
    disconnectPort(portId: string) {
      if (child) send({ type: 'disconnect', portId })
    },
    /** A batch added or cleared a vault file's read error: the notice events the vault's windows show live (SE4). */
    onReadErrors(listener: (events: NoticeEvent[]) => void) {
      readErrorListeners.add(listener)
      return () => { readErrorListeners.delete(listener) }
    },
    onChanged(listener: (event: IndexChangedEvent) => void) {
      changedListeners.add(listener)
      return () => { changedListeners.delete(listener) }
    },
    /** The service exited unexpectedly: its ports are dead (main reconnects the windows, which reopen their vaults). */
    onExited(listener: (code: number) => void) {
      exitListeners.add(listener)
      return () => { exitListeners.delete(listener) }
    },
    onReady(listener: (event: Extract<IndexServiceEvent, { type: 'ready' }>) => void) {
      readyListeners.add(listener)
      return () => { readyListeners.delete(listener) }
    },
    /** Every message sent for the vaults so far has been handled by the service. */
    async idle(): Promise<void> {
      for (const key of [...queued.keys()]) await flush(queuedRoots.get(key) ?? key)
      await chains.drain()
      if (child) await request({ type: 'stats' })
    },
    async stats(): Promise<IndexServiceStats & { forwardedPaths: Record<string, Record<string, number>>; vaultStates: Record<string, string> }> {
      const stats = await request<IndexServiceStats>({ type: 'stats' })
      return { ...stats, forwardedPaths, vaultStates: Object.fromEntries([...vaults].map(([root, state]) => [root, state.status])) }
    },
    checkpoint() {
      return request<{ busy: boolean; log: number; checkpointed: number }>({ type: 'checkpoint' })
    },
    running: () => child !== null,
    /**
     * Stops the service: waits up to `timeoutMs` for its writes to finish, then ends the process.
     * The time limit aborts the shutdown request, so that waiter does not stay pending after the
     * process is dropped (a late reply or exit then has nothing to settle).
     */
    async shutdown(timeoutMs = 1_500) {
      const running = child
      if (!running) {
        disposed = true
        return
      }
      try {
        await request({ type: 'shutdown' }, withTimeout(undefined, timeoutMs))
      } catch {
        // best-effort: not acknowledged in time, or the service rejected shutdown. End the process either way.
      }
      disposed = true
      child = null
      await stopService(running)
    },
    dispose() {
      disposed = true
      if (child) void stopService(child)
      child = null
    },
  }
}

export type IndexServiceHost = ReturnType<typeof createIndexServiceHost>
export type { IndexWriteResult }
