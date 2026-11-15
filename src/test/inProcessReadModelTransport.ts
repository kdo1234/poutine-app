import { runReadModelOp, type ReadModelOpArgs, type ReadModelOpName, type ReadModelOpResult } from '../services/readModel/client/ops'
import { withVaultCurrentUsers } from '../services/readModel/client/servicePortTransport'
import { readModelAbortError, ReadModelUnavailableError, type ReadModelChange, type ReadModelChangeEvent, type ReadModelChangeListener, type ReadModelReadState, type ReadModelRequest, type ReadModelTransport, type ReadModelView } from '../services/readModel/client/types'
import type { SqlConnection } from '../services/readModel/sqlConnection'
import { readModelDb, vaultScopeIds, type VaultScope } from '../services/readModel/vaultScope'
import { onTestIndexWrite } from './nodeSqliteIndex'
import { at } from './at';

/**
 * The read-model client's transport in unit tests (READ-7): it runs the operation registry
 * (ops.ts) in-process against node:sqlite test indexes (nodeSqliteIndex.ts), exactly as a device
 * index owner's reader does — one SQL query per operation over the vaults of the scope, which
 * must share one database (a session read across vaults is one query, as in the device index).
 * Index writes announced on the test bus become change events for the vaults served from that
 * database.
 */

/** What the transport needs of one test index (a `PoutineIndex` satisfies it). */
export type TestIndexHandle = { db: SqlConnection; vaultId: string; schemaStale?: boolean }

/** One vault the test serves, primary first, and its own current user. */
export type TestIndexSource = { vaultId: string; index: TestIndexHandle | null; currentUserId?: string }

export interface InProcessReadModelTransport extends ReadModelTransport {
  setSources(sources: readonly TestIndexSource[]): void
  notifyChanged(vaultId: string, changed: readonly ReadModelChange[]): void
  dispose(): void
}

function served(sources: readonly TestIndexSource[], vaultIds: readonly string[]): { db: SqlConnection; schemaStale: boolean } {
  const indexes = vaultIds.map((vaultId) => {
    const index = sources.find((source) => source.vaultId === vaultId)?.index
    if (!index) throw new ReadModelUnavailableError([vaultId])
    return index
  })
  const db = at(indexes, 0).db
  if (indexes.some((index) => index.db !== db)) throw new Error('A session read covers vaults of one database (open them on one test connection).')
  return { db, schemaStale: indexes.some((index) => index.schemaStale === true) }
}

/** Answers one request synchronously against the test indexes (the transport's body, and test views). */
export function runInProcessRequest(sources: readonly TestIndexSource[], request: ReadModelRequest): unknown {
  const { op, scope } = request
  const vaultIds = vaultScopeIds(scope)
  if (vaultIds.length === 0) throw new ReadModelUnavailableError([], 'No vault is mounted in this session.')
  const { db, schemaStale } = served(sources, vaultIds)
  const args = typeof scope === 'string' || op !== 'listRows' ? request.args : withVaultCurrentUsers(request.args, vaultIds, sources)
  return runReadModelOp(op as ReadModelOpName, readModelDb(db, scope), args as never, { schemaStale })
}

export function createInProcessReadModelTransport(options: { cloneData?: boolean } = {}): InProcessReadModelTransport {
  const cloneData = options.cloneData ?? true
  const listeners = new Set<ReadModelChangeListener>()
  let sources: readonly TestIndexSource[] = []
  let indexVersion = 0
  const cloned = <T>(value: T): T => (cloneData ? structuredClone(value) : value)

  function emit(vaultId: string, changed: readonly ReadModelChange[]) {
    if (changed.length === 0) return
    indexVersion += 1
    const event: ReadModelChangeEvent = { vaultId, changed: changed.map((change) => ({ ...change })), indexVersion }
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // One listener's failure must not keep the others stale.
      }
    }
  }

  const stopWrites = onTestIndexWrite(({ db, changed }) => {
    for (const source of sources) if (source.index?.db === db) emit(source.vaultId, changed)
  })

  return {
    execute(request, executeOptions = {}) {
      const signal = executeOptions.signal
      return new Promise((resolve, reject) => {
        queueMicrotask(() => {
          if (signal?.aborted) {
            reject(readModelAbortError())
            return
          }
          try {
            resolve(cloned(runInProcessRequest(sources, cloned(request))))
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          }
        })
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSources(next) {
      const previous = sources
      sources = [...next]
      for (const source of sources) {
        const before = previous.find((entry) => entry.vaultId === source.vaultId)
        if ((before?.index?.db ?? null) !== (source.index?.db ?? null) || (before && (before.currentUserId ?? '') !== (source.currentUserId ?? ''))) emit(source.vaultId, [{ kind: '*' }])
      }
      for (const before of previous) {
        if (before.index && !sources.some((entry) => entry.vaultId === before.vaultId)) emit(before.vaultId, [{ kind: '*' }])
      }
    },
    notifyChanged(vaultId, changed) {
      emit(vaultId, changed)
    },
    dispose() {
      stopWrites()
      listeners.clear()
      sources = []
    },
  }
}

/** A synchronous view over test indexes: every read answers at once (an error answers `undefined`). */
export function inProcessReadModelView(sources: readonly TestIndexSource[], scope: VaultScope): ReadModelView {
  const make = (viewScope: VaultScope): ReadModelView => {
    const state = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, readScope?: VaultScope): ReadModelReadState<ReadModelOpResult<N>> => {
      try {
        const data = runInProcessRequest(sources, { op, args, scope: readScope ?? viewScope } as never) as ReadModelOpResult<N>
        return { data: structuredClone(data), status: 'success', error: undefined, isFetching: false }
      } catch (error) {
        return { data: undefined, status: 'error', error, isFetching: false }
      }
    }
    return {
      scope: viewScope,
      state,
      read: (op, args, readScope) => {
        const answer = state(op, args, readScope)
        return answer.status === 'success' ? answer.data : undefined
      },
      withScope: (next) => make(next),
    }
  }
  return make(scope)
}
