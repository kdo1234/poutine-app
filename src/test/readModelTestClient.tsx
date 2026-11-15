import { useState, type ReactNode } from 'react'
import { createReadModelClient } from '../services/readModel/client/client'
import { createInProcessReadModelTransport, inProcessReadModelView, type TestIndexHandle, type TestIndexSource } from './inProcessReadModelTransport'
import type { ServiceVaultSource } from '../services/readModel/client/servicePortTransport'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import type { ReadModelClient, ReadModelReadState, ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import type { VaultScope } from '../services/readModel/vaultScope'
import { ReadModelProvider } from '../app/readModel/ReadModelContext'
import { testVaultId } from './readModelTestDb'

/**
 * Read-model client doubles for tests (READ-7): the same operation registry the device index
 * owners run, in-process over node:sqlite test indexes (inProcessReadModelTransport.ts).
 *
 * - `testReadModelView(index)`: a synchronous view (answers at once) for render-time
 *   helpers under test.
 * - `testReadModelReader(index)` / `testReadModelClient(...)`: the async client, as services get it.
 * - `fakeReadModelView(handlers)` / `fakeReadModelReader(handlers)`: answers from handlers per
 *   operation (unhandled operations answer `undefined` / reject as unavailable).
 * - `ReadModelTestProvider`: the app's provider over a test index, for component tests.
 */

type IndexLike = Pick<TestIndexHandle, 'db' | 'vaultId'> & { schemaStale?: boolean }

function handleOf(index: IndexLike): TestIndexHandle {
  return { db: index.db, vaultId: index.vaultId, schemaStale: index.schemaStale === true }
}

export type TestReadModelSources = Record<string, IndexLike | null>

function sourcesOf(primary: IndexLike | null, vaultId: string, others: TestReadModelSources = {}, currentUserIds: Record<string, string> = {}): TestIndexSource[] {
  return [
    { vaultId, index: primary ? handleOf(primary) : null, ...(currentUserIds[vaultId] ? { currentUserId: currentUserIds[vaultId] } : {}) },
    ...Object.entries(others).map(([id, index]) => ({ vaultId: id, index: index ? handleOf(index) : null, ...(currentUserIds[id] ? { currentUserId: currentUserIds[id] } : {}) })),
  ]
}

const loading = { data: undefined, status: 'loading', error: undefined, isFetching: true } as const

/** A synchronous view over test indexes: every read answers immediately (errors answer `undefined`). */
export function testReadModelView(index: IndexLike | null, options: { vaultId?: string; others?: TestReadModelSources; currentUserIds?: Record<string, string>; scope?: VaultScope } = {}): ReadModelView {
  const vaultId = options.vaultId ?? index?.vaultId ?? testVaultId
  return inProcessReadModelView(sourcesOf(index, vaultId, options.others, options.currentUserIds), options.scope ?? vaultId)
}

/** The app's client over test indexes (the in-process transport). */
function testReadModelClient(index: IndexLike | null, options: { vaultId?: string; others?: TestReadModelSources; currentUserIds?: Record<string, string> } = {}): ReadModelClient & { vaultId: string; setSources: (sources: TestIndexSource[]) => void } {
  const vaultId = options.vaultId ?? index?.vaultId ?? testVaultId
  const transport = createInProcessReadModelTransport({ cloneData: true })
  transport.setSources(sourcesOf(index, vaultId, options.others, options.currentUserIds))
  return Object.assign(createReadModelClient(transport), { vaultId, setSources: (sources: TestIndexSource[]) => transport.setSources(sources) })
}

/** The client bound to the test index's vault. */
export function testReadModelReader(index: IndexLike | null, options: { vaultId?: string; others?: TestReadModelSources; currentUserIds?: Record<string, string>; scope?: VaultScope } = {}): ReadModelReader {
  const client = testReadModelClient(index, options)
  return client.reader(options.scope ?? client.vaultId)
}

export type FakeReadModelHandlers = { [N in ReadModelOpName]?: (args: ReadModelOpArgs<N>, scope: VaultScope) => ReadModelOpResult<N> | undefined }

/** A view answering from per-operation handlers (a handler's `undefined` = not answered / unavailable). */
export function fakeReadModelView(handlers: FakeReadModelHandlers, scope: VaultScope = testVaultId): ReadModelView {
  const make = (viewScope: VaultScope): ReadModelView => {
    const state = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, readScope?: VaultScope): ReadModelReadState<ReadModelOpResult<N>> => {
      const handler = handlers[op] as ((args: ReadModelOpArgs<N>, scope: VaultScope) => ReadModelOpResult<N> | undefined) | undefined
      if (!handler) return loading
      try {
        const data = handler(args, readScope ?? viewScope)
        return data === undefined ? { data: undefined, status: 'error', error: new Error('unavailable'), isFetching: false } : { data, status: 'success', error: undefined, isFetching: false }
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

/** A reader answering from per-operation handlers (unhandled or `undefined`: rejects as unavailable). */
export function fakeReadModelReader(handlers: FakeReadModelHandlers, scope: VaultScope = testVaultId): ReadModelReader {
  const reader: ReadModelReader = {
    scope,
    query: async (op, args) => {
      const handler = handlers[op] as ((args: unknown, scope: VaultScope) => unknown) | undefined
      const data = handler?.(args, scope)
      if (data === undefined) throw new Error(`Read-model operation ${op} is unavailable in this test.`)
      return data as never
    },
    withScope: (next) => fakeReadModelReader(handlers, next),
  }
  return reader
}

/**
 * A transport for the app's provider over test indexes: the provider names the vaults it
 * serves (`setSources`), and each is answered from its test index (`indexes`, by vault id).
 */
export function testProviderTransport(indexes: Record<string, IndexLike | null>) {
  const transport = createInProcessReadModelTransport({ cloneData: true })
  const setTestSources = transport.setSources.bind(transport)
  return Object.assign(transport, {
    setSources(sources: readonly ServiceVaultSource[]) {
      setTestSources(sources.map((source) => {
        const index = indexes[source.vaultId]
        return { ...source, index: index ? handleOf(index) : null }
      }))
    },
  })
}

/** The app's read-model provider over a test index (component tests). */
export function ReadModelTestProvider({ index, vaultId, children }: { index: IndexLike | null; vaultId?: string; children: ReactNode }) {
  const id = vaultId ?? index?.vaultId ?? testVaultId
  const [transport] = useState(() => testProviderTransport({ [id]: index }))
  return <ReadModelProvider primaryVaultId={id} transport={transport}>{children}</ReadModelProvider>
}
