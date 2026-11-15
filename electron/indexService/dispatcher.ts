import type { IndexReadOutcome, IndexScope, IndexWriteResult, WriterCommand } from '../../src/services/deviceIndex/protocol'
import { indexReadFailure } from '../../src/services/readModel/client/indexWireProtocol'
import { errorMessage } from '../../src/domain/errors.ts'
import { serialChain } from '../../src/domain/keyedSerial'

/**
 * The index service's dispatcher: every read and write of the device index goes through it.
 *
 * - Reads: one request per read-model operation, queued in arrival order and run on the
 *   first idle reader thread (each with its own connection), so a slow search never holds
 *   up a list page behind it on a single connection. A request with a `supersedes` key
 *   cancels the same client's older request with that key (queued: never runs; running:
 *   its answer is dropped); a client can cancel by id, and a closed client's reads go.
 * - Writes: serialized, one batch at a time, on the one writer thread.
 * - Checkpoints: the dispatcher owns them. Under a continuous read load SQLite's automatic
 *   checkpoint can never reset the WAL (some reader always holds a snapshot), so it grows
 *   without bound (gigabytes in minutes). When a batch leaves more than `walFrameLimit`
 *   frames in the WAL, the dispatcher holds new reads, lets the running ones finish, runs
 *   `wal_checkpoint(TRUNCATE)` with no reader in the file, and lets the held reads go.
 *   The same drain switches the readers to a new file (the versioned rebuild).
 */

export type ReaderPort = {
  read(op: string, args: unknown, scope: IndexScope): Promise<IndexReadOutcome>
  /** Re-opens the reader's connection on the file at `path` (it is idle when this is called). */
  open(path: string): Promise<void>
  /** Ends the reader's thread (a reader stuck past its read budget; it stops once its query returns). */
  terminate?(): unknown
}

export type WriterPort = {
  call(command: WriterCommand): Promise<unknown>
}

export type ReadRequest = {
  client: string
  id: number
  op: string
  args: unknown
  scope: IndexScope
  supersedes?: string
}

export type DispatcherStats = {
  reads: number
  readsCancelled: number
  checkpoints: number
  checkpointsBusy: number
  maxWalFrames: number
  lastWalFrames: number
  heldReadsMax: number
  /** Reads answered `timeout` (past `readBudgetMs`), each reader replaced. */
  readsTimedOut: number
}

type PendingRead = {
  request: ReadRequest
  resolve: (outcome: IndexReadOutcome) => void
  settled: boolean
}

const cancelledOutcome: IndexReadOutcome = indexReadFailure('cancelled')

export type IndexDispatcherOptions = {
  readers: readonly ReaderPort[]
  writer: WriterPort
  /** WAL frames after a write batch above which the dispatcher drains and truncates the WAL. */
  walFrameLimit: number
  log?: (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void
  /**
   * A read's time budget. Past it the read answers `timeout`, its reader is ended and replaced
   * (`replaceReader`), so a runaway query never holds a reader, the other reads or a checkpoint.
   */
  readBudgetMs?: number
  /** A new reader, open on the file the readers read, in place of a stuck one. */
  replaceReader?: (stuck: ReaderPort) => Promise<ReaderPort>
  /** A replaced reader still runs its query this long past the budget (native code ends no sooner). */
  stuckLimitMs?: number
  /** …then the service can't free it (it holds a WAL snapshot and a core): it restarts. */
  onReaderStuck?: () => void
}

/** The read budget: list pages and searches answer in milliseconds; a runaway query is cut here. */
const defaultReadBudgetMs = 15_000
/** How long a replaced reader may keep running before the service restarts. */
const defaultStuckReaderLimitMs = 60_000

export class IndexDispatcher {
  private readonly idle: ReaderPort[]
  /** Every live reader (a stuck one leaves it when it is replaced). */
  private readonly readers: ReaderPort[]
  /** Readers ended past their budget whose query has not returned yet. */
  private readonly stuck = new Set<ReaderPort>()
  private readonly queue: PendingRead[] = []
  private readonly running = new Set<PendingRead>()
  private holding = 0
  private drained: Array<() => void> = []
  private writeChain = serialChain()
  private checkpointQueued = false
  private closed = false
  private readonly options: IndexDispatcherOptions
  readonly stats: DispatcherStats = { reads: 0, readsCancelled: 0, checkpoints: 0, checkpointsBusy: 0, maxWalFrames: 0, lastWalFrames: 0, heldReadsMax: 0, readsTimedOut: 0 }

  constructor(options: IndexDispatcherOptions) {
    this.options = options
    this.idle = [...options.readers]
    this.readers = [...options.readers]
  }

  read(request: ReadRequest): Promise<IndexReadOutcome> {
    if (this.closed) return Promise.resolve(indexReadFailure('closed'))
    if (request.supersedes !== undefined) {
      this.cancelWhere((pending) => pending.request.client === request.client && pending.request.supersedes === request.supersedes)
    }
    return new Promise((resolve) => {
      this.queue.push({ request, resolve, settled: false })
      if (this.holding > 0) this.stats.heldReadsMax = Math.max(this.stats.heldReadsMax, this.queue.length)
      this.pump()
    })
  }

  cancel(client: string, id: number) {
    this.cancelWhere((pending) => pending.request.client === client && pending.request.id === id)
  }

  /** A client went away (its window closed): its reads are cancelled. */
  cancelClient(client: string) {
    this.cancelWhere((pending) => pending.request.client === client)
  }

  /** Runs one write batch after every write submitted before it; may schedule a checkpoint. */
  async write<T = unknown>(command: WriterCommand): Promise<T> {
    const value = await this.writeChain.run(() => this.options.writer.call(command))
    const frames = (value as Partial<IndexWriteResult> | null)?.walFrames
    // A rebuild truncates the WAL it grew even below the limit (PF12): it is the biggest batch there is.
    if (typeof frames === 'number') this.noteWalFrames(frames, command.type === 'rebuild')
    return value as T
  }

  /** Drains the readers and truncates the WAL now (after the writes already submitted). */
  checkpoint(): Promise<{ busy: boolean; log: number; checkpointed: number }> {
    return this.writeChain.run(() =>
      this.withReadsDrained(async () => {
        const result = await this.options.writer.call({ type: 'checkpoint', mode: 'TRUNCATE' }) as { busy: boolean; log: number; checkpointed: number }
        this.stats.checkpoints += 1
        if (result.busy) this.stats.checkpointsBusy += 1
        this.stats.lastWalFrames = result.busy ? result.log : 0
        return result
      }),
    )
  }

  /** Re-opens every reader on `path` once no read runs (the versioned rebuild's switch). */
  switchReaders(path: string): Promise<void> {
    return this.withReadsDrained(async () => {
      await Promise.all(this.readers.map((reader) => reader.open(path)))
    })
  }

  /** Every write submitted so far has finished. */
  async writesIdle(): Promise<void> {
    await this.writeChain.settled()
  }

  close() {
    this.closed = true
    this.cancelWhere(() => true)
  }

  private noteWalFrames(frames: number, afterRebuild = false) {
    this.stats.lastWalFrames = frames
    this.stats.maxWalFrames = Math.max(this.stats.maxWalFrames, frames)
    const limit = afterRebuild ? 0 : this.options.walFrameLimit
    if (frames <= limit || this.checkpointQueued) return
    this.checkpointQueued = true
    void this.checkpoint()
      .catch((error: unknown) => this.options.log?.('warn', 'index_service.checkpoint_failed', { message: errorMessage(error) }))
      .finally(() => { this.checkpointQueued = false })
  }

  /** Holds new reads, waits for the running ones, runs `body` with no reader active, then lets the reads go. */
  private async withReadsDrained<T>(body: () => Promise<T>): Promise<T> {
    this.holding += 1
    try {
      if (this.running.size > 0) await new Promise<void>((resolve) => this.drained.push(resolve))
      return await body()
    } finally {
      this.holding -= 1
      this.pump()
    }
  }

  private cancelWhere(match: (pending: PendingRead) => boolean) {
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const pending = this.queue[index]
      if (!pending || !match(pending)) continue
      this.queue.splice(index, 1)
      this.settle(pending, cancelledOutcome, true)
    }
    // A running read can't be interrupted; its answer is dropped when it arrives.
    for (const pending of this.running) if (match(pending)) this.settle(pending, cancelledOutcome, true)
  }

  private settle(pending: PendingRead, outcome: IndexReadOutcome, cancelled = false) {
    if (pending.settled) return
    pending.settled = true
    if (cancelled) this.stats.readsCancelled += 1
    pending.resolve(outcome)
  }

  private pump() {
    while (this.holding === 0 && this.idle.length > 0 && this.queue.length > 0) {
      const pending = this.queue.shift() as PendingRead
      const reader = this.idle.shift() as ReaderPort
      this.running.add(pending)
      this.stats.reads += 1
      const { op, args, scope } = pending.request
      const budget = setTimeout(() => this.expire(pending, reader), this.options.readBudgetMs ?? defaultReadBudgetMs)
      ;(budget as { unref?: () => void }).unref?.()
      void (async () => {
        const outcome = await reader.read(op, args, scope)
          .catch((): IndexReadOutcome => indexReadFailure('read-failed'))
        clearTimeout(budget)
        // A reader replaced past its budget: its late answer is dropped, and it serves no more.
        if (this.stuck.delete(reader)) return
        this.running.delete(pending)
        this.idle.push(reader)
        this.settle(pending, outcome)
        this.noteDrained()
        this.pump()
      })()
    }
  }

  private noteDrained() {
    if (this.running.size > 0 || this.drained.length === 0) return
    const waiting = this.drained
    this.drained = []
    for (const resolve of waiting) resolve()
  }

  /** A read outran its budget: it answers `timeout`; its reader is ended and replaced. */
  private expire(pending: PendingRead, reader: ReaderPort) {
    if (!this.running.delete(pending)) return
    this.stats.readsTimedOut += 1
    this.stuck.add(reader)
    const index = this.readers.indexOf(reader)
    if (index >= 0) this.readers.splice(index, 1)
    this.settle(pending, indexReadFailure('timeout'))
    this.options.log?.('warn', 'index_service.read_timed_out', { op: pending.request.op })
    try { reader.terminate?.() } catch {
      // best-effort: a reader that has already gone
    }
    const limit = setTimeout(() => {
      if (!this.stuck.has(reader)) return
      this.options.log?.('error', 'index_service.reader_stuck', { op: pending.request.op })
      this.options.onReaderStuck?.()
    }, this.options.stuckLimitMs ?? defaultStuckReaderLimitMs)
    ;(limit as { unref?: () => void }).unref?.()
    this.noteDrained()
    const replaceReader = this.options.replaceReader
    if (this.closed || !replaceReader) return
    void (async () => {
      let fresh
      try {
        fresh = await replaceReader(reader)
      } catch (error: unknown) {
        return this.options.log?.('error', 'index_service.reader_replace_failed', { message: errorMessage(error) })
      }
      this.readers.push(fresh)
      this.idle.push(fresh)
      this.pump()
    })()
  }
}
