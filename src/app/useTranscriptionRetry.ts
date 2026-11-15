/**
 * Per-transcript "Retry transcription" state (E2, desktop optional engines):
 * lists the transcript's failed chunks whose audio main kept in temp, and
 * re-runs them (src/app/transcriptionRetry.ts). Hosts without the bridge
 * (browser) report nothing to retry. On iOS the same methods list and retry the
 * clips PoutineSpeech kept (one per retry id, one day). A retry runs as a `transcription`
 * job on the Jobs list (R25) through the owner's `startTranscriptionJob`.
 */
import { useCallback, useEffect, useState } from 'react'
import { platformApi, platformMethod } from '../platform/platformApi'
import { retryFailedTranscriptions, type FailedTranscription } from './transcriptionRetry'
import { retryTranscriptionStart, retryTranscriptionStep, retryTranscriptionSummary, type StartTranscriptionJob } from './transcriptionJob'

export function useTranscriptionRetry(transcriptId: string, refreshKey: string, place: (retryId: string, text: string) => Promise<void>, startJob: StartTranscriptionJob) {
  const [items, setItems] = useState<FailedTranscription[]>([])
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const list = platformMethod('failedTranscriptions')
    if (!list || !transcriptId) {
      setItems([])
      return
    }
    try {
      setItems(await list(transcriptId))
    } catch {
      setItems([])
    }
  }, [transcriptId])

  useEffect(() => {
    void refresh()
  }, [refresh, refreshKey])

  const retry = useCallback(async () => {
    const api = platformApi()
    const run = api?.retryTranscription
    const discard = api?.discardFailedTranscription
    if (!run || !discard || retrying) return
    setRetrying(true)
    setError('')
    const job = startJob({
      id: `transcription-retry:${transcriptId}`,
      title: 'Retry transcription',
      sourceTabId: `transcript:${transcriptId}`,
      step: retryTranscriptionStart(items.length),
    })
    let summary = 'The retry stopped.'
    let failed = true
    try {
      const outcome = await retryFailedTranscriptions({ items, retry: run, place, discard, onProgress: (done, total) => job.step(retryTranscriptionStep(done, total)) })
      summary = retryTranscriptionSummary(outcome)
      failed = outcome.failed > 0
      if (failed) setError(`Retry failed: ${outcome.error ?? 'transcription failed again.'}`)
    } finally {
      job.end(failed ? 'error' : 'complete', summary)
      await refresh()
      setRetrying(false)
    }
  }, [place, items, refresh, retrying, startJob, transcriptId])

  return { count: items.length, retrying, error, retry }
}
