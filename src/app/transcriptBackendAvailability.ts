import { useEffect, useState } from 'react'
import { transcriptBackends } from '../config/appConfig'
import { transcriptBackendFallbackNotice } from '../domain/appNotices'
import type { TranscriptBackend } from '../domain/types'
import type { ComponentFeatureStatus } from '../platform/componentPlatformTypes'
import { platformApi, platformMethod } from '../platform/platformApi'
import { reportUiPromiseFailure, publishAppNotice } from './appNoticeStore'

/** The backend a missing one falls back to: Apple Speech, which needs no component. */
const defaultTranscriptBackend: TranscriptBackend = 'apple-speech'

/** True when the component registry says `backend` cannot run now (not installed, or unsupported here); an unknown or failed read counts as usable. */
function transcriptBackendMissing(status: Pick<ComponentFeatureStatus, 'state'> | null | undefined): boolean {
  return status?.state === 'not-installed' || status?.state === 'unsupported'
}

async function backendStatus(backend: TranscriptBackend): Promise<ComponentFeatureStatus | null> {
  try {
    return await platformMethod('componentFeatureStatus')?.({ kind: 'transcript', backend }) ?? null
  } catch {
    // best-effort: a missing transcription backend status is unknown
    return null
  }
}

const probeCaches = new WeakMap<object, Map<TranscriptBackend, Promise<ComponentFeatureStatus | null>>>()

/** `backendStatus` once per backend until the registry reports a component change, so a live transcription does not cross the bridge for every chunk. Without the change signal, every call probes. */
function cachedBackendStatus(backend: TranscriptBackend): Promise<ComponentFeatureStatus | null> {
  const bridge = platformApi()
  if (!bridge?.onComponentsChanged) return backendStatus(backend)
  let cache = probeCaches.get(bridge)
  if (!cache) {
    const fresh = new Map<TranscriptBackend, Promise<ComponentFeatureStatus | null>>()
    cache = fresh
    bridge.onComponentsChanged(() => fresh.clear())
    probeCaches.set(bridge, fresh)
  }
  const known = cache.get(backend)
  if (known) return known
  const probe = backendStatus(backend)
  cache.set(backend, probe)
  return probe
}

/**
 * The backend a transcription should use: `backend`, or the default with a notice when the component
 * registry (the one availability probe, item 9.1) says the selected one is not installed. Selecting a
 * missing backend stays possible, so its Install… can be reached; only a transcription falls back.
 */
export async function usableTranscriptBackend(backend: TranscriptBackend): Promise<TranscriptBackend> {
  if (backend === defaultTranscriptBackend || !transcriptBackendMissing(await cachedBackendStatus(backend))) return backend
  const name = transcriptBackends.find((item) => item.id === backend)?.name ?? backend
  publishAppNotice(transcriptBackendFallbackNotice(name, transcriptBackends.find((item) => item.id === defaultTranscriptBackend)?.name ?? defaultTranscriptBackend))
  return defaultTranscriptBackend
}

/** Which of `ids` the component registry says are missing, re-read on every component change (the picker marks them Not installed); empty off desktop. */
export function useMissingTranscriptBackends(ids: readonly TranscriptBackend[]): ReadonlySet<TranscriptBackend> {
  const [missing, setMissing] = useState<ReadonlySet<TranscriptBackend>>(new Set())
  const key = ids.join(',')
  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.componentFeatureStatus) return undefined
    const wanted = key ? key.split(',') as TranscriptBackend[] : []
    let cancelled = false
    const refresh = () => {
      void (async () => {
        try {
          const statuses = await Promise.all(wanted.map(async (backend) => [backend, await backendStatus(backend)] as const))
          if (!cancelled) setMissing(new Set(statuses.filter(([, status]) => transcriptBackendMissing(status)).map(([backend]) => backend)))
        } catch (error: unknown) {
          return reportUiPromiseFailure(error)
        }
      })()
    }
    refresh()
    const unsubscribe = bridge.onComponentsChanged?.(refresh)
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [key])
  return missing
}
