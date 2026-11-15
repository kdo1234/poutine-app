import { readModelQueryKey } from './queryCache'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from './ops'
import type { ReadModelReadState, ReadModelReader, ReadModelView } from './types'
import type { VaultScope } from '../vaultScope'

/** Passes before `resolveReadModelView` gives up on a computation that keeps asking new questions. */
const maxPasses = 12

type Answer = ReadModelReadState<unknown>

/**
 * Runs a render-time helper (one written against a `ReadModelView`) outside render: in an
 * event handler, an effect, a service. `compute` runs against a view over answers fetched
 * through `reader`; every question it asked that had no answer yet is sent (in parallel),
 * and `compute` runs again until it asks nothing new — so a helper is written once and
 * serves render (the tracked view) and async callers alike. A failed read answers
 * `undefined` (as in render: the helper's unavailable path). `compute` must be pure.
 */
export async function resolveReadModelView<T>(reader: ReadModelReader, compute: (view: ReadModelView) => T): Promise<T> {
  const answers = new Map<string, Answer>()
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const missing = new Map<string, { op: ReadModelOpName; args: unknown; scope: VaultScope }>()
    const make = (viewScope: VaultScope): ReadModelView => {
      const state = <N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, readScope?: VaultScope): ReadModelReadState<ReadModelOpResult<N>> => {
        const scope = readScope ?? viewScope
        const key = readModelQueryKey(op, args, scope)
        const answer = answers.get(key)
        if (answer) return answer as ReadModelReadState<ReadModelOpResult<N>>
        missing.set(key, { op, args, scope })
        return { data: undefined, status: 'loading', error: undefined, isFetching: true }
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
    const result = compute(make(reader.scope))
    if (missing.size === 0) return result
    await Promise.all([...missing].map(async ([key, request]) => {
      const scoped = request.scope === reader.scope ? reader : reader.withScope(request.scope)
      try {
        const data = await scoped.query(request.op, request.args as never)
        answers.set(key, { data, status: 'success', error: undefined, isFetching: false })
      } catch (error) {
        answers.set(key, { data: undefined, status: 'error', error, isFetching: false })
      }
    }))
  }
  throw new Error('A read-model computation kept asking new questions.')
}
