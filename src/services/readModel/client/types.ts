import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from './ops'
import type { VaultScope } from '../vaultScope'
import { abortError } from '../../../domain/errors'

/**
 * What one index write changed in one vault. `kind` is an object kind or `chat`, or a
 * meta kind (`embedding`, `indexState`); `*` means the vault's whole index was replaced
 * (a load, a rebuild, a vault switch). `id` narrows it to one object when known.
 */
export type ReadModelChange = { kind: string; id?: string }

/** A field of a changed object whose value the write changed, as the index held it before and after (device index service). */
export type ReadModelFieldTransition = { kind: string; id: string; field: string; before: string; after: string }

/** A change notification from the index owner (one per write that changed rows). */
export type ReadModelChangeEvent = {
  vaultId: string
  changed: ReadModelChange[]
  /** Monotonic per owner: a later event never describes an older index state. */
  indexVersion: number
  /** What made the write (device index service): a queue write, a sync, a catch-up, a rebuild, a store write. */
  source?: string
  /** Reported fields the write changed (device index service: a task's status). */
  transitions?: ReadModelFieldTransition[]
}

export type ReadModelChangeListener = (event: ReadModelChangeEvent) => void

export type ReadModelRequest<N extends ReadModelOpName = ReadModelOpName> = {
  op: N
  args: ReadModelOpArgs<N>
  scope: VaultScope
}

export type ReadModelQueryOptions = {
  /** Aborts the request: a superseded render-time query, a closed panel. */
  signal?: AbortSignal
  /**
   * A query slot (the query cache's entry): a newer request with the same key cancels the
   * older one where the reads run (the device index service drops it unrun, or its answer).
   */
  supersedes?: string
}

/**
 * How a client reaches the index owner: the device index's port (servicePortTransport.ts, over
 * the desktop's MessagePort or the iOS scheme's fetch port, schemeFetchTransport.ts), or in unit
 * tests an in-process transport over test indexes (src/test/inProcessReadModelTransport.ts).
 * Requests and results are structured-cloneable data.
 */
export interface ReadModelTransport {
  execute(request: ReadModelRequest, options?: ReadModelQueryOptions): Promise<unknown>
  subscribe(listener: ReadModelChangeListener): () => void
}

/** One per window: every index read of the window goes through it. */
export interface ReadModelClient {
  query<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope: VaultScope, options?: ReadModelQueryOptions): Promise<ReadModelOpResult<N>>
  subscribe(listener: ReadModelChangeListener): () => void
  /** The client bound to one scope (memoized per scope), for services that read one vault set. */
  reader(scope: VaultScope): ReadModelReader
}

/** A client bound to a vault scope: what non-render services take in place of an index. */
export interface ReadModelReader {
  readonly scope: VaultScope
  query<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, options?: ReadModelQueryOptions): Promise<ReadModelOpResult<N>>
  /** The same client bound to another scope. */
  withScope(scope: VaultScope): ReadModelReader
}

/** The read model cannot answer for a vault in the scope (no index loaded, or closed). READ-5. */
export class ReadModelUnavailableError extends Error {
  readonly vaultIds: string[]
  constructor(vaultIds: readonly string[], message = 'The vault index has no answer for this vault yet.') {
    super(message)
    this.name = 'ReadModelUnavailableError'
    this.vaultIds = [...vaultIds]
  }
}

/** The error of a request aborted before it answered (superseded or cancelled). */
export function readModelAbortError(): Error {
  return abortError('Read-model request aborted.')
}

export function isReadModelUnavailableError(error: unknown): error is ReadModelUnavailableError {
  return error instanceof ReadModelUnavailableError || (error instanceof Error && error.name === 'ReadModelUnavailableError')
}

/** The state of one read as the query cache holds it (queryCache.ts). */
export type ReadModelReadState<T> = {
  data: T | undefined
  status: 'loading' | 'success' | 'error'
  error: unknown
  isFetching: boolean
  /** True when `data` is the previous question's answer standing in while this one loads
   *  (`useReadModelView` for lists and search): never an answer to this question. */
  isPlaceholder?: boolean
}

/**
 * A render-time view of the read model (`useReadModelView`, src/app/readModel/hooks.ts):
 * `read` answers from the window's query cache — `undefined` until the answer has arrived
 * (or when the read failed: `state` tells which) — and the component that owns the view
 * re-renders when an answer it read arrives or changes. Render-time helpers take a view in
 * place of an index; a view's identity changes whenever an answer it served changed, so
 * memos keyed on it recompute.
 */
export interface ReadModelView {
  /** The vault scope reads use when they name none (the primary vault, or a session). */
  readonly scope: VaultScope
  read<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope?: VaultScope): ReadModelOpResult<N> | undefined
  state<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope?: VaultScope): ReadModelReadState<ReadModelOpResult<N>>
  /** The same view reading another scope by default (a session, a list's vault filter). */
  withScope(scope: VaultScope): ReadModelView
}
