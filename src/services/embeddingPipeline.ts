import { ServerConnectionError } from './ai'
import { logRuntimeError, poutineRuntimeLogger } from './logger'
import type { ObjectEmbeddingStats, ObjectEmbeddingUpsert } from './readModel/embeddings'
import { resolveEmbeddingModelProfile, type EmbeddingModelDigestLookup } from './embeddingModelIdentity'
import { isReadModelUnavailableError, type ReadModelReader } from './readModel/client/types'
import { errorMessage, isAbortError } from '../domain/errors.ts'

/**
 * Background embedding pipeline.
 *
 * Incrementally embeds read-model rows whose `sourceHash` changed (see
 * src/services/readModel/embeddings.ts), in small batches, yielding between
 * batches so it never blocks indexing or the UI. When the embedding model is
 * unset or the Ollama server is unreachable the run is a graceful no-op.
 * Runs are single-flight: schedule/run calls while a run is active coalesce
 * into at most one follow-up run.
 *
 * Pending targets and stats are reads (the read-model client, READ-7). The embedding writes
 * go to the index's owner: the in-window index (iOS until Phase 4), or on the desktop the
 * device index service's app-local embeddings store (the window sends only the vectors it
 * computed; object vectors never come back to a window, semantic search runs in the service).
 * The Ollama calls stay here, in the window: it already owns the model settings, the remote-host
 * consent and the power gate, and the service needs no network client of its own.
 */

type EmbeddingPipelineState = 'idle' | 'running' | 'disabled' | 'unavailable' | 'error'

export type EmbeddingPipelineStatus = {
  state: EmbeddingPipelineState
  model: string
  embedded: number
  total: number
  message?: string
}

/** Where the embeddings are written: the in-window index (iOS), or the device index service's embedding store (desktop, async). */
export type EmbeddingPipelineIndex = {
  upsertObjectEmbeddings?: (model: string, rows: readonly ObjectEmbeddingUpsert[]) => void | Promise<unknown>
  pruneStaleObjectEmbeddings?: () => number | Promise<unknown>
  clearObjectEmbeddings?: () => void | Promise<unknown>
}

export type EmbeddingPipelineRunSummary = {
  state: EmbeddingPipelineState
  embeddedCount: number
  message?: string
}

export type EmbeddingPipelineDeps = {
  /** The live index the embeddings are written to. */
  index: () => EmbeddingPipelineIndex | null | undefined
  /** The same vault's read model: pending targets and stats are read through it. */
  readModel: () => ReadModelReader | null | undefined
  embeddingModel: () => string
  embedTexts: (model: string, texts: string[], signal?: AbortSignal) => Promise<number[][]>
  /** The digest the embedding server lists for a model the catalog does not know: its vectors are keyed by it (AI6). */
  modelDigest?: EmbeddingModelDigestLookup
  onStatus?: (status: EmbeddingPipelineStatus) => void
  persist?: () => Promise<void> | void
  batchSize?: number
  yieldBetweenBatches?: () => Promise<void>
  scheduleDelayMs?: number
}

const defaultBatchSize = 16
const defaultScheduleDelayMs = 3000
const defaultYield = () => new Promise<void>((resolve) => queueMicrotask(resolve))

export function createEmbeddingPipeline(deps: EmbeddingPipelineDeps) {
  const batchSize = Math.max(1, deps.batchSize ?? defaultBatchSize)
  const yieldBetweenBatches = deps.yieldBetweenBatches ?? defaultYield
  let running: Promise<EmbeddingPipelineRunSummary> | null = null
  let rerunRequested = false
  let scheduleTimer: ReturnType<typeof setTimeout> | null = null
  let abortController: AbortController | null = null
  let stopped = false
  let lastStatus: EmbeddingPipelineStatus = { state: 'idle', model: '', embedded: 0, total: 0 }

  function publish(status: EmbeddingPipelineStatus) {
    lastStatus = status
    deps.onStatus?.(status)
  }

  async function statsFor(reader: ReadModelReader, model: string): Promise<ObjectEmbeddingStats> {
    try {
      return await reader.query('objectEmbeddingStats', { model })
    } catch {
      return { embedded: 0, pending: 0, total: 0 }
    }
  }

  async function runOnce(): Promise<EmbeddingPipelineRunSummary> {
    const model = deps.embeddingModel().trim()
    const index = deps.index()
    const reader = deps.readModel()
    if (!model) {
      publish({ state: 'disabled', model: '', embedded: 0, total: 0 })
      return { state: 'disabled', embeddedCount: 0 }
    }
    if (!reader || !index?.upsertObjectEmbeddings) {
      publish({ state: 'idle', model, embedded: 0, total: 0 })
      return { state: 'idle', embeddedCount: 0 }
    }

    abortController = new AbortController()
    const signal = abortController.signal
    let embeddedCount = 0
    // Coverage is read once per run (two COUNTs, PF6); progress counts the objects this run embeds.
    let stats: ObjectEmbeddingStats = { embedded: 0, pending: 0, total: 0 }
    const progress = () => ({ embedded: Math.min(stats.total, stats.embedded + embeddedCount), total: stats.total })
    try {
      // Vectors are stored under the model's identity (name, weights digest, dimension) and its
      // documents carry the model's task prefix (AI6). A model the catalog does not know is keyed
      // by the digest its server lists, read once per run.
      const profile = await resolveEmbeddingModelProfile(model, deps.modelDigest, signal)
      await index.pruneStaleObjectEmbeddings?.()
      stats = await statsFor(reader, profile.identity)
      publish({ state: 'running', model, ...progress() })
      while (!signal.aborted && !stopped) {
        const targets = await reader.query('pendingEmbeddingTargets', { model: profile.identity, limit: batchSize })
        if (!targets.length) break
        const texts = targets.flatMap((target) => target.chunks.map((chunk) => `${profile.documentPrefix}${chunk}`))
        const vectors = await deps.embedTexts(model, texts, signal)
        let offset = 0
        await index.upsertObjectEmbeddings(profile.identity, targets.map((target) => {
          const rows = vectors.slice(offset, offset + target.chunks.length)
          offset += target.chunks.length
          return { kind: target.kind, id: target.id, sourceHash: target.sourceHash, vectors: rows }
        }))
        embeddedCount += targets.length
        publish({ state: 'running', model, ...progress() })
        await yieldBetweenBatches()
      }
      if (embeddedCount > 0) await deps.persist?.()
      publish({ state: 'idle', model, ...progress() })
      return { state: 'idle', embeddedCount }
    } catch (error) {
      const current = progress()
      if (embeddedCount > 0) {
        try {
          await deps.persist?.()
        } catch (error) {
          logRuntimeError('index.embedding_persist_failed', error)
          // keep the original failure reason below
        }
      }
      if (isReadModelUnavailableError(error)) {
        // The index went away mid-run (vault switch, recovery): nothing to embed now.
        publish({ state: 'idle', model, embedded: current.embedded, total: current.total })
        return { state: 'idle', embeddedCount }
      }
      if (error instanceof ServerConnectionError || (isAbortError(error))) {
        // Ollama down (or run aborted): silent no-op, retry on the next schedule.
        publish({ state: 'unavailable', model, embedded: current.embedded, total: current.total })
        return { state: 'unavailable', embeddedCount }
      }
      const message = errorMessage(error)
      poutineRuntimeLogger.exception('embedding_pipeline.run_failed', error, { model })
      publish({ state: 'error', model, embedded: current.embedded, total: current.total, message })
      return { state: 'error', embeddedCount, message }
    } finally {
      abortController = null
    }
  }

  async function run(): Promise<EmbeddingPipelineRunSummary> {
    if (running) {
      rerunRequested = true
      return running
    }
    running = (async () => {
      let summary = await runOnce()
      while (rerunRequested && !stopped) {
        rerunRequested = false
        summary = await runOnce()
      }
      return summary
    })()
    try {
      return await running
    } finally {
      running = null
    }
  }

  function schedule(delayMs = deps.scheduleDelayMs ?? defaultScheduleDelayMs) {
    if (stopped) return
    if (scheduleTimer) clearTimeout(scheduleTimer)
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null
      void run()
    }, delayMs)
  }

  async function rebuild(): Promise<EmbeddingPipelineRunSummary> {
    const index = deps.index()
    await index?.clearObjectEmbeddings?.()
    return run()
  }

  /** Cancels a scheduled or in-flight run; later schedule/run calls still work. */
  function pause() {
    rerunRequested = false
    if (scheduleTimer) clearTimeout(scheduleTimer)
    scheduleTimer = null
    abortController?.abort()
  }

  function stop() {
    stopped = true
    pause()
  }

  return {
    run,
    schedule,
    rebuild,
    pause,
    stop,
    status: () => lastStatus,
  }
}
