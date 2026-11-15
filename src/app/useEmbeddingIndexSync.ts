import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { setRemoteEmbeddingConsentHost } from '../services/consentStore'
import { useConsents } from './useConsents'
import { embedOllamaTexts } from '../services/ai'
import { createEmbeddingPipeline, type EmbeddingPipelineRunSummary, type EmbeddingPipelineStatus } from '../services/embeddingPipeline'
import type { ReadModelReader } from '../services/readModel/client/types'
import { deviceIndexTransport } from '../services/deviceIndexService'
import type { EmbeddingPipelineIndex } from '../services/embeddingPipeline'
import type { VaultScope } from '../services/readModel/vaultScope'
import { ollamaEmbeddingModelDigest } from '../services/embeddingModelIdentity'
import {
  backgroundEmbeddingGate,
  shownEmbeddingStatus,
  usePowerSource,
} from './backgroundEmbeddingPolicy'

const embeddingSyncIntervalMs = 60_000

/** The vectors go to the device index owner's embeddings store for the vault (no index in the window). */
function deviceIndexEmbeddingStore(scope: VaultScope | undefined): EmbeddingPipelineIndex | null {
  const transport = deviceIndexTransport()
  if (!transport || typeof scope !== 'string' || !scope) return null
  return {
    upsertObjectEmbeddings: (model, rows) => transport.store({ kind: 'embeddings-upsert', vaultId: scope, model, rows: rows.map((row) => ({ kind: row.kind, id: row.id, sourceHash: row.sourceHash, vectors: row.vectors.map((vector) => [...vector]) })) }),
    pruneStaleObjectEmbeddings: () => transport.store({ kind: 'embeddings-prune', vaultId: scope }),
    clearObjectEmbeddings: () => transport.store({ kind: 'embeddings-clear', vaultId: scope }),
  }
}

export type UseEmbeddingIndexSyncDeps = {
  /** The same vault's read model (`useReadModel().primary`): pending targets and stats are read through it. */
  readModel: ReadModelReader
  workspaceReady: boolean
  vaultPath: string
  embeddingModel: string
  ollamaBaseUrl: string
}

/**
 * Background embedding sync: keeps the local semantic-search vector store in
 * step with the SQLite read model. Schedules an incremental run shortly after
 * the workspace index (re)loads or the model changes, and re-checks
 * periodically so index deltas get embedded without blocking indexing or UI.
 * Background runs need AC power, plus consent naming the host when the
 * embedding Ollama is another machine (backgroundEmbeddingPolicy); an explicit
 * rebuild is always allowed.
 */
export function useEmbeddingIndexSync(deps: UseEmbeddingIndexSyncDeps) {
  const [pipelineStatus, setEmbeddingStatus] = useState<EmbeddingPipelineStatus>({ state: 'idle', model: deps.embeddingModel, embedded: 0, total: 0 })
  const embeddingModelRef = useRef(deps.embeddingModel)
  const ollamaBaseUrlRef = useRef(deps.ollamaBaseUrl)
  const vaultPathRef = useRef(deps.vaultPath)
  const readModelRef = useRef(deps.readModel)
  // The pipeline's callbacks read the latest deps; they are stored after render, never during it.
  useLayoutEffect(() => {
    readModelRef.current = deps.readModel
    embeddingModelRef.current = deps.embeddingModel
    ollamaBaseUrlRef.current = deps.ollamaBaseUrl
    vaultPathRef.current = deps.vaultPath
  })

  // Made on first use outside render (an effect or a rebuild), so its callbacks never read refs during render.
  const pipelineRef = useRef<ReturnType<typeof createEmbeddingPipeline> | null>(null)
  const pipeline = useCallback(() => pipelineRef.current ??= createEmbeddingPipeline({
    index: () => deviceIndexEmbeddingStore(readModelRef.current?.scope),
    readModel: () => readModelRef.current,
    embeddingModel: () => embeddingModelRef.current,
    embedTexts: (model, texts, signal) => embedOllamaTexts(model, texts, ollamaBaseUrlRef.current, signal),
    modelDigest: (model, signal) => ollamaEmbeddingModelDigest(ollamaBaseUrlRef.current)(model, signal),
    onStatus: setEmbeddingStatus,
  }), [])

  useEffect(() => () => {
    pipelineRef.current?.stop()
    pipelineRef.current = null
  }, [])

  const remoteConsentHost = useConsents().remoteEmbeddingHost
  const powerSource = usePowerSource()

  const embeddingGate = backgroundEmbeddingGate({
    ollamaBaseUrl: deps.ollamaBaseUrl,
    embeddingModel: deps.embeddingModel,
    powerSource,
    remoteConsentHost,
  })
  const embeddingHost = embeddingGate.host
  /** Consent covers the current (remote) host only; a loopback host needs none. */
  const backgroundEmbeddingConsent = embeddingGate.consented

  const setBackgroundEmbeddingConsent = useCallback((consent: boolean) => {
    setRemoteEmbeddingConsentHost(consent ? embeddingHost : null)
  }, [embeddingHost])

  const backgroundAllowed = embeddingGate.state === 'run'
  const embeddingStatus = useMemo(() => shownEmbeddingStatus(pipelineStatus, embeddingGate.state), [pipelineStatus, embeddingGate.state])

  useEffect(() => {
    if (!backgroundAllowed || !deps.workspaceReady || !deviceIndexTransport()) return
    pipeline().schedule()
    const interval = window.setInterval(() => pipeline().schedule(0), embeddingSyncIntervalMs)
    return () => {
      window.clearInterval(interval)
      // Consent withdrawn or unplugged: cancel any scheduled/in-flight run.
      pipeline().pause()
    }
  }, [backgroundAllowed, deps.workspaceReady, deps.embeddingModel, pipeline])

  const rebuildEmbeddings = useCallback((): Promise<EmbeddingPipelineRunSummary> => pipeline().rebuild(), [pipeline])

  return { embeddingStatus, rebuildEmbeddings, backgroundEmbeddingConsent, setBackgroundEmbeddingConsent, remoteConsentHost, powerSource, embeddingGate }
}
