import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from './ops'
import { readModelAbortError, type ReadModelClient, type ReadModelQueryOptions, type ReadModelReader, type ReadModelTransport } from './types'
import type { VaultScope } from '../vaultScope'

/** Stable text of a scope (cache keys, reader memoization). Order is kept: the first vault is the session's primary. */
export function readModelScopeKey(scope: VaultScope): string {
  return typeof scope === 'string' ? scope : JSON.stringify(scope)
}

/**
 * The window's read-model client over a transport. `query` sends one registered operation
 * (ops.ts) with plain args for a vault scope and resolves with its plain result; render-time
 * reads go through the query cache and hooks (src/app/readModel/), never through here directly.
 */
export function createReadModelClient(transport: ReadModelTransport): ReadModelClient {
  const readers = new Map<string, ReadModelReader>()
  const client: ReadModelClient = {
    query<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope: VaultScope, options: ReadModelQueryOptions = {}) {
      if (options.signal?.aborted) return Promise.reject(readModelAbortError())
      return transport.execute({ op, args, scope }, options) as Promise<ReadModelOpResult<N>>
    },
    subscribe(listener) {
      return transport.subscribe(listener)
    },
    reader(scope) {
      const key = readModelScopeKey(scope)
      let reader = readers.get(key)
      if (!reader) {
        reader = {
          scope,
          query: (op, args, options) => client.query(op, args, scope, options),
          withScope: (next) => client.reader(next),
        }
        readers.set(key, reader)
      }
      return reader
    },
  }
  return client
}
