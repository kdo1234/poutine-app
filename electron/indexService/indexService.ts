import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { removePathIfPresentSync } from '../atomicWrite'
import { indexedVaultRoots } from '../../src/services/readModel/deviceIndexState'
import { vaultScopeIds } from '../../src/services/readModel/vaultScope'
import { openNodeSqliteConnection } from '../../src/services/readModel/nodeSqliteConnection'
import { poutineIndexSchemaVersion, workspaceIndexSchemaVersion } from '../../src/services/sqliteIndex'
import type { IndexWriterStats } from '../../src/services/deviceIndex/indexWriter'
import { IndexDispatcher } from './dispatcher'
import { indexFileName, indexFileVersion, type IndexChangedEvent, type IndexedVault, type IndexPortMessage, type IndexScope, type IndexServiceCommand, type IndexServiceEvent, type IndexServiceStats, type IndexStoreCommand, type IndexWriteResult, type OpenVaultResult } from '../../src/services/deviceIndex/protocol'
import { readerPort, writerPort, type WorkerEndpoint } from './workers'
import { parsePortRequest } from './portRequest'
import { indexReadFailure, indexReadReasonFrom } from '../../src/services/readModel/client/indexWireProtocol'
import { errnoCode, errorMessage } from '../../src/domain/errors.ts'
import { logElectronError } from '../logger'

/**
 * The device index service (the Electron utility process's body; `indexServiceMain.ts` binds
 * it to the process). ONE native SQLite index file per device for every vault, at
 * `<folder>/index-v<N>.sqlite` (N: the schema version), owned here: one writer thread and
 * `readerCount` reader threads, each with its own `node:sqlite` connection, behind one
 * dispatcher (`dispatcher.ts`). Only the service writes the index; main tells it what changed
 * (a queue write, a sync, a vault-open catch-up) and windows read through a MessagePort each.
 *
 * Versioned rebuild (STORE-7): a schema change is a new file, never a migration or a file
 * replaced while open. When only an older version's file exists, the readers stay on it while
 * the writer builds the new file vault by vault (main opens each vault the old file names, or
 * says it skips it); once every one is built or skipped, the readers switch to the new file
 * and the old one is deleted.
 */

export type ServicePort = {
  postMessage(message: IndexPortMessage): void
  onMessage(listener: (message: unknown) => void): void
  close(): void
}

export type IndexServiceOptions = {
  /** The folder holding the index files (userData). */
  folder: string
  spawnWriter(): WorkerEndpoint
  spawnReader(): WorkerEndpoint
  /** Events to Electron main (replies, change broadcasts, logs). */
  post(event: IndexServiceEvent): void
  readerCount?: number
  walFrameLimit?: number
  schemaVersion?: number
  /** A read's time budget (`dispatcher.ts`; tests shorten it). */
  readBudgetMs?: number
  stuckReaderLimitMs?: number
  /** A reader stuck past every limit can't be freed: the process ends and main restarts it. */
  exit?: (code: number) => void
}

/** Frames (pages) the WAL may hold after a write batch before the dispatcher truncates it: 4 096 × 4 KiB ≈ 16 MiB. */
const defaultWalFrameLimit = 4_096

function removeIndexFile(path: string) {
  for (const suffix of ['', '-wal', '-shm']) removePathIfPresentSync(`${path}${suffix}`)
}

function olderIndexFiles(folder: string, version: number): Array<{ path: string; version: number }> {
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .map((name) => ({ name, version: indexFileVersion(name) }))
    .filter((entry): entry is { name: string; version: number } => entry.version !== null && entry.version < version)
    .sort((left, right) => right.version - left.version)
    .map((entry) => ({ path: join(folder, entry.name), version: entry.version }))
}

/** The vaults an older index file holds (read once, read-only), [] when it can't be read. */
function vaultsOfFile(path: string) {
  try {
    const conn = openNodeSqliteConnection(path, { readOnly: true })
    try {
      return indexedVaultRoots(conn)
    } finally {
      conn.close()
    }
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('index.older_unreadable', error)
    return []
  }
}

/** True when the file at `path` holds an index of another schema version (never opened by the writer).
 *  Read-only (CH5): reading the stamp of another version's file never writes it, not even its WAL mode. */
export function holdsOtherSchema(path: string, version: number) {
  try {
    const conn = openNodeSqliteConnection(path, { readOnly: true })
    try {
      const stored = poutineIndexSchemaVersion(conn)
      return stored !== 0 && stored !== version
    } finally {
      conn.close()
    }
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('index.schema_unreadable', error)
    return true
  }
}

export async function startIndexService(options: IndexServiceOptions) {
  const version = options.schemaVersion ?? workspaceIndexSchemaVersion
  const file = join(options.folder, indexFileName(version))
  const older = existsSync(file) ? [] : olderIndexFiles(options.folder, version)
  // A current-version file that holds another schema (a damaged stamp) is not open anywhere
  // yet: it is removed and built again, never written through.
  if (existsSync(file) && holdsOtherSchema(file, version)) removeIndexFile(file)
  const readFileAtStart = older[0]?.path ?? file
  const pendingVaults = new Map((older[0] ? vaultsOfFile(older[0].path) : []).map((vault) => [vault.vaultId, vault.root]))

  const writer = writerPort(options.spawnWriter())
  await writer.call({ type: 'open', path: file, walFrameLimit: options.walFrameLimit })
  const readers = Array.from({ length: Math.max(1, options.readerCount ?? 3) }, () => readerPort(options.spawnReader()))
  await Promise.all(readers.map((reader) => reader.open(readFileAtStart)))
  let readFile = readFileAtStart
  const log = (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => options.post({ type: 'log', level, event, details })
  const dispatcher = new IndexDispatcher({
    readers,
    writer,
    walFrameLimit: options.walFrameLimit ?? defaultWalFrameLimit,
    log,
    readBudgetMs: options.readBudgetMs,
    stuckLimitMs: options.stuckReaderLimitMs,
    // A reader stuck past its read budget is replaced by a new thread on the file the readers read.
    async replaceReader(stuck) {
      const index = readers.indexOf(stuck as (typeof readers)[number])
      if (index >= 0) readers.splice(index, 1)
      const fresh = readerPort(options.spawnReader())
      await fresh.open(readFile)
      readers.push(fresh)
      return fresh
    },
    onReaderStuck: () => options.exit?.(70),
  })

  const ports = new Map<string, ServicePort>()
  const subscribed = new Set<string>()
  // SEC-1: the vaults each window's port may read (main binds it to the vaults that window mounted).
  const portVaults = new Map<string, Set<string>>()
  /** The newest version broadcast per vault: a port granted the vault later learns it (it missed those broadcasts). */
  const latestVersion = new Map<string, number>()
  let broadcasts = 0
  let rebuilds = 0
  const unavailableReads: Record<string, number> = {}
  let switching: Promise<void> | null = null

  // The vaults whose index answers reads: built in the file the readers read. A vault the
  // file does not hold, or whose first build has not finished (a new vault, a copy refused,
  // a vault the versioned rebuild has not reached), answers `unavailable` (READ-2, READ-5):
  // never an empty answer that reads as "nothing references this".
  const builtInFile = new Set((await writer.call({ type: 'vaults' }) as IndexedVault[]).filter((vault) => vault.built).map((vault) => vault.vaultId))
  const readable = new Set(readFileAtStart === file ? builtInFile : (older[0] ? vaultsOfFile(older[0].path).map((vault) => vault.vaultId) : []))

  function unreadableVaults(scope: IndexScope) {
    return vaultScopeIds(scope).filter((vaultId) => !readable.has(vaultId))
  }

  /** A vault's index now answers reads (its first build finished): every window refetches it. */
  function becameReadable(vaultId: string, indexVersion: number) {
    if (readable.has(vaultId)) return
    readable.add(vaultId)
    broadcast({ vaultId, indexVersion, changed: [{ kind: '*' }], source: 'rebuild' })
  }

  /** To main, and to each subscribed port bound to the event's vault only (SEC-1: ids and kinds of another vault stay out). */
  function broadcast(event: IndexChangedEvent) {
    broadcasts += 1
    latestVersion.set(event.vaultId, Math.max(latestVersion.get(event.vaultId) ?? 0, event.indexVersion))
    options.post({ type: 'changed', ...event })
    for (const portId of subscribed) {
      if (portVaults.get(portId)?.has(event.vaultId)) ports.get(portId)?.postMessage({ type: 'changed', ...event })
    }
  }

  /** Once every vault of the older file is built (or skipped), the readers move to the new file. */
  function maybeSwitch() {
    if (readFile === file || pendingVaults.size > 0 || switching) return
    switching = (async () => {
      try {
        await dispatcher.switchReaders(file)
        const old = readFile
        readFile = file
        // The readers now read the new file: only what was built in it answers.
        const before = new Set(readable)
        readable.clear()
        for (const vaultId of builtInFile) readable.add(vaultId)
        for (const vaultId of new Set([...before, ...readable])) broadcast({ vaultId, indexVersion: 0, changed: [{ kind: '*' }], source: 'rebuild' })
        for (const entry of olderIndexFiles(options.folder, version)) removeIndexFile(entry.path)
        log('info', 'index_service.switched', { from: old, to: file })
        options.post({ type: 'switched', file })
      } catch (error: unknown) {
        return log('error', 'index_service.switch_failed', { message: errorMessage(error) })
      } finally {
        switching = null
      }
    })()
  }

  function wrote(result: IndexWriteResult) {
    if (result.source === 'rebuild') rebuilds += 1
    const built = result.source === 'rebuild' || result.source === 'catch-up'
    if (built) builtInFile.add(result.vaultId)
    const wasReadable = readable.has(result.vaultId)
    // A rebuild replaced the vault's rows wholesale, even when no row changed: a window whose
    // read failed (the first-run search check) refetches instead of keeping that error.
    if ((result.changed.length > 0 || result.source === 'rebuild') && wasReadable) {
      broadcast({
        vaultId: result.vaultId,
        indexVersion: result.indexVersion,
        changed: result.source === 'rebuild' ? [{ kind: '*' }] : result.changed,
        source: result.source,
        ...(result.transitions.length > 0 ? { transitions: result.transitions } : {}),
      })
    }
    if (built && readFile === file) becameReadable(result.vaultId, result.indexVersion)
    if (result.source === 'rebuild' && pendingVaults.delete(result.vaultId)) maybeSwitch()
  }

  /** A window's write to an app-local store (usage, embeddings), in order with the index batches. */
  async function store(command: IndexStoreCommand) {
    const result = await dispatcher.write<{ vaultId: string; indexVersion: number; changed: boolean }>({ type: 'store', command })
    if (result.changed) broadcast({ vaultId: result.vaultId, indexVersion: result.indexVersion, changed: [{ kind: 'embedding' }], source: 'store' })
    return null
  }

  function reply(requestId: number | undefined, work: Promise<unknown>) {
    void (async () => {
      let value
      try {
        value = await work
      } catch (error: unknown) {
        if (requestId !== undefined) options.post({ type: 'reply', requestId, ...indexReadFailure(indexReadReasonFrom((error as { code?: unknown }).code)) })
        else log('error', 'index_service.command_failed', { message: errorMessage(error) })
        return
      }
      if (requestId !== undefined) options.post({ type: 'reply', requestId, ok: true, value })
    })()
  }

  async function stats(): Promise<IndexServiceStats> {
    const [writerStats, vaults] = await Promise.all([
      dispatcher.write<IndexWriterStats | null>({ type: 'stats' }),
      dispatcher.write<IndexedVault[]>({ type: 'vaults' }),
    ])
    return {
      file,
      readFile,
      vaults,
      pendingVaults: [...pendingVaults.keys()],
      ...dispatcher.stats,
      writeBatches: writerStats?.writeBatches ?? 0,
      indexedByVault: writerStats?.indexedByVault ?? {},
      indexedPaths: writerStats?.indexedPaths ?? {},
      commitReadPaths: writerStats?.commitReadPaths ?? {},
      broadcasts,
      rebuilds,
      unavailableReads: { ...unavailableReads },
      ports: ports.size,
    }
  }

  /** SEC-1: what a window's read names outside the vaults main bound its port to (it mounted). */
  function outsidePortVaults(portId: string, scope: IndexScope): string[] {
    const allowed = portVaults.get(portId)
    return vaultScopeIds(scope).filter((vaultId) => !allowed?.has(vaultId))
  }

  function connectPort(portId: string, port: ServicePort, vaultIds: readonly string[]) {
    ports.get(portId)?.close()
    ports.set(portId, port)
    portVaults.set(portId, new Set(vaultIds))
    // SEC-1: a window's message is checked before any field of it is read, and nothing it sends
    // can throw out of here (one bad message would end the service for every window).
    port.onMessage((message) => {
      try {
        handlePortMessage(portId, port, message)
      } catch (error) {
        log('error', 'index_service.port_message_failed', { portId, message: errorMessage(error) })
      }
    })
  }

  function handlePortMessage(portId: string, port: ServicePort, message: unknown) {
    const parsed = parsePortRequest(message)
    if (!parsed.ok) {
      log('warn', 'index_service.port_message_refused', { portId, reason: parsed.reason })
      if (parsed.id !== null) port.postMessage({ type: 'result', id: parsed.id, ...indexReadFailure('read-failed') })
      return
    }
    const request = parsed.request
    if (request.type === 'read') {
      const outside = outsidePortVaults(portId, request.scope)
      if (outside.length > 0) {
        // `unavailable` (READ-5): a window may read before its vault's readiness was granted;
        // the grant tells it to refetch (`port-vaults`). Nothing of the vault is answered.
        port.postMessage({ type: 'result', id: request.id, ...indexReadFailure('unavailable') })
        return
      }
      const unreadable = unreadableVaults(request.scope)
      if (unreadable.length > 0 && vaultScopeIds(request.scope).length > 0) {
        for (const vaultId of unreadable) unavailableReads[vaultId] = (unavailableReads[vaultId] ?? 0) + 1
        port.postMessage({ type: 'result', id: request.id, ...indexReadFailure('unavailable') })
        return
      }
      void (async () => {
        let outcome
        try {
          outcome = await dispatcher.read({ client: portId, id: request.id, op: request.op, args: request.args, scope: request.scope, supersedes: request.supersedes })
        } catch (_error: unknown) {
          return port.postMessage({ type: 'result', id: request.id, ...indexReadFailure('read-failed') })
        }
        return port.postMessage({ type: 'result', id: request.id, ...outcome })
      })()
    } else if (request.type === 'store') {
      // SEC-1: a window writes the app-local stores only for a vault it mounted.
      if (outsidePortVaults(portId, request.command.vaultId).length > 0) {
        port.postMessage({ type: 'result', id: request.id, ...indexReadFailure('scope') })
        return
      }
      void (async () => {
        let value
        try {
          value = await store(request.command)
        } catch (_error: unknown) {
          return port.postMessage({ type: 'result', id: request.id, ...indexReadFailure('read-failed') })
        }
        return port.postMessage({ type: 'result', id: request.id, ok: true, value })
      })()
    } else if (request.type === 'cancel') {
      dispatcher.cancel(portId, request.id)
    } else if (request.type === 'subscribe') {
      subscribed.add(portId)
    } else {
      subscribed.delete(portId)
    }
  }

  function disconnectPort(portId: string) {
    dispatcher.cancelClient(portId)
    subscribed.delete(portId)
    portVaults.delete(portId)
    ports.get(portId)?.close()
    ports.delete(portId)
  }

  async function shutdown() {
    dispatcher.close()
    await dispatcher.writesIdle()
    for (const portId of [...ports.keys()]) disconnectPort(portId)
    await Promise.allSettled(readers.map((reader) => reader.close()))
    // best-effort: closing the writer as the service shuts down
    await writer.call({ type: 'close' }).catch(() => undefined)
    for (const reader of readers) reader.terminate()
    writer.terminate()
  }

  function handle(command: IndexServiceCommand, transferred: readonly ServicePort[] = []) {
    switch (command.type) {
      case 'open-vault':
        reply(command.requestId, (async () => {
          const result = await dispatcher.write<OpenVaultResult>({ type: 'open-vault', vaultId: command.vaultId, root: command.root })
          if (!result.ok) return result
          // Rows re-keyed to the opened id are built as they were under the old one.
          const carriedBuilt = result.rekeyed !== undefined && builtInFile.has(result.rekeyed.from)
          // A retired id's rows are gone (or moved): it answers no read any more.
          for (const vaultId of result.retired ?? []) {
            builtInFile.delete(vaultId)
            readable.delete(vaultId)
          }
          if (carriedBuilt) {
            builtInFile.add(result.vaultId)
            if (readFile === file) becameReadable(result.vaultId, result.rekeyed?.indexVersion ?? 0)
          }
          return result
        })())
        return
      case 'apply':
        reply(command.requestId, (async () => {
          const result = await dispatcher.write<IndexWriteResult>({ type: 'apply', vaultId: command.vaultId, root: command.root, changes: command.changes, head: command.head, source: command.source, ...(command.covered ? { covered: command.covered } : {}) })
          wrote(result)
          return result
        })())
        return
      case 'rebuild':
        reply(command.requestId, (async () => {
          const result = await dispatcher.write<IndexWriteResult>({ type: 'rebuild', vaultId: command.vaultId, root: command.root, head: command.head })
          wrote(result)
          return result
        })())
        return
      case 'committed':
        reply(command.requestId, (async () => {
          const result = await dispatcher.write<IndexWriteResult>({ type: 'committed', vaultId: command.vaultId, root: command.root, from: command.from, head: command.head, changes: command.changes, pending: command.pending })
          wrote(result)
          return result
        })())
        return
      case 'skip-vault':
        if (pendingVaults.delete(command.vaultId)) maybeSwitch()
        return
      case 'forget-vault':
        // The device no longer knows the vault: its rows go, and it answers no read any more
        // (an older file being replaced does not rebuild it either).
        reply(command.requestId, (async () => {
          const result = await dispatcher.write<{ root: string; forgotten: string[] }>({ type: 'forget-vault', root: command.root })
          let switchable = false
          const pendingFromRoot = [...pendingVaults].filter(([, root]) => root === command.root).map(([vaultId]) => vaultId)
          for (const vaultId of new Set([...result.forgotten, ...pendingFromRoot])) {
            builtInFile.delete(vaultId)
            readable.delete(vaultId)
            if (pendingVaults.delete(vaultId)) switchable = true
          }
          if (switchable) maybeSwitch()
          return result
        })())
        return
      case 'connect':
        if (transferred[0]) connectPort(command.portId, transferred[0], command.vaultIds ?? [])
        return
      case 'port-vaults': {
        const port = ports.get(command.portId)
        if (port) {
          const before = portVaults.get(command.portId) ?? new Set<string>()
          portVaults.set(command.portId, new Set(command.vaultIds))
          // A newly granted vault answered `unavailable` to this window so far: it refetches it.
          if (subscribed.has(command.portId)) {
            for (const vaultId of command.vaultIds) {
              if (!before.has(vaultId)) port.postMessage({ type: 'changed', vaultId, indexVersion: latestVersion.get(vaultId) ?? 0, changed: [{ kind: '*' }], source: 'rebuild' })
            }
          }
        }
        reply(command.requestId, Promise.resolve(null))
        return
      }
      case 'disconnect':
        disconnectPort(command.portId)
        return
      case 'stats':
        reply(command.requestId, stats())
        return
      case 'checkpoint':
        reply(command.requestId, dispatcher.checkpoint())
        return
      case 'shutdown':
        reply(command.requestId, shutdown())
        return
    }
  }

  options.post({ type: 'ready', file, readFile, pendingVaults: [...pendingVaults].map(([vaultId, root]) => ({ vaultId, root })) })
  maybeSwitch()
  return { handle, stats, shutdown, dispatcher, file, switched: () => switching ?? Promise.resolve() }
}

export type IndexService = Awaited<ReturnType<typeof startIndexService>>
