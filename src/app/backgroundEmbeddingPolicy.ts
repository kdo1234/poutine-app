import { useEffect, useState } from 'react'
import { consentWords, embeddingTarget, type EmbeddingTarget } from '../domain/consents'
import { currentPowerSource, subscribePowerSource, type PowerSource } from '../domain/powerState'
import { retainHostPowerBridge } from './hostPowerBridge'

/**
 * Background semantic-search embedding (replaces Phase 0's
 * always-opt-in):
 * - the embedding Ollama URL is loopback (this device) → index automatically,
 *   but only on AC power;
 * - it points at another machine → vault text would leave this device, so
 *   background indexing waits for explicit consent naming that host
 *   (Settings → Semantic search). Consent is stored per host: pointing the URL
 *   somewhere else asks again (src/domain/consents.ts, which also
 *   gates every search query: semanticSearchRows).
 * An explicit Rebuild embeddings is not gated here.
 */

export type { PowerSource }

export type BackgroundEmbeddingGate = EmbeddingTarget & {
  state: 'run' | 'paused-battery' | 'needs-consent' | 'disabled'
}

/** The embedding status Settings shows: the pipeline's, or why the gate holds background indexing back. */
export type ShownEmbeddingStatus = { state: string; embedded: number; total: number; message?: string }

/** The pipeline status (embeddingPipeline.ts) with a holding gate's state in place of its own. */
type WithGateState<S extends ShownEmbeddingStatus> = Omit<S, 'state'> & { state: S['state'] | 'paused-battery' | 'needs-consent' }

/**
 * J6-2: a paused (battery) or consent-waiting gate is the reason nothing is being embedded, so it
 * replaces the pipeline's idle, error or unavailable state; a run already going is shown as is.
 */
export function shownEmbeddingStatus<S extends ShownEmbeddingStatus>(status: S, gate: BackgroundEmbeddingGate['state']): WithGateState<S> {
  if (status.state === 'running' || (gate !== 'paused-battery' && gate !== 'needs-consent')) return status
  return { ...status, state: gate }
}

/** The Settings → Semantic search status line. */
export function embeddingStatusLabel(embeddingModel: string, status: ShownEmbeddingStatus): string {
  if (!embeddingModel) return 'Semantic search is disabled.'
  if (status.state === 'running') return `Embedding objects… ${status.embedded} of ${status.total}.`
  if (status.state === 'unavailable') return 'Ollama is not reachable. Embeddings will resume automatically.'
  if (status.state === 'error') return status.message || 'Embedding failed.'
  if (status.state === 'paused-battery') return `Paused on battery power: ${status.embedded} of ${status.total} objects embedded. Embedding resumes when this device is plugged in.`
  if (status.state === 'needs-consent') return consentWords['remote-embedding'].waiting(status.embedded, status.total)
  return `${status.embedded} of ${status.total} objects embedded.`
}

/**
 * The one quiet line global search and the command palette show while semantic results are
 * unavailable because the gate holds embedding back (paused on battery, or waiting for consent);
 * null while indexing normally, ready, disabled, or failing for another reason.
 */
export function semanticIndexNoticeLabel(embeddingModel: string, status: ShownEmbeddingStatus): string | null {
  if (!embeddingModel) return null
  if (status.state !== 'paused-battery' && status.state !== 'needs-consent') return null
  return embeddingStatusLabel(embeddingModel, status)
}

export function backgroundEmbeddingGate(input: {
  ollamaBaseUrl: string
  embeddingModel: string
  powerSource: PowerSource
  remoteConsentHost: string | null
}): BackgroundEmbeddingGate {
  const target = embeddingTarget(input.ollamaBaseUrl, input.remoteConsentHost)
  if (!input.embeddingModel) return { state: 'disabled', ...target }
  if (!target.consented) return { state: 'needs-consent', ...target }
  if (input.powerSource !== 'ac') return { state: 'paused-battery', ...target }
  return { state: 'run', ...target }
}

/** The host power source. Unknown until the platform bridge reports one, and unknown is not AC. */
export function usePowerSource(): PowerSource {
  const [powerSource, setPowerSource] = useState<PowerSource>(currentPowerSource)
  useEffect(() => {
    const release = retainHostPowerBridge()
    const unsubscribe = subscribePowerSource(setPowerSource)
    return () => {
      unsubscribe()
      release()
    }
  }, [])
  return powerSource
}
