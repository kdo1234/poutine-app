import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { useTranscriptionRetry } from './useTranscriptionRetry'
import { transcriptionJobStarter } from './transcriptionJob'
import type { BackgroundJob } from './types'

/** The Jobs list the retry publishes to (R25). */
function jobsList() {
  let jobs: BackgroundJob[] = []
  const startJob = transcriptionJobStarter((update) => { jobs = update(jobs) }, () => '2026-10-30T12:00:00.000Z')
  return { startJob, jobs: () => jobs }
}

afterEach(() => { initPlatformApi(null as unknown as PlatformApi) })

describe('useTranscriptionRetry (E2)', () => {
  it('lists failed chunks, retries them into the transcript, discards the audio once saved, and refreshes', async () => {
    let kept = [{ retryId: 'r1', createdAt: '2026-09-26T10:00:00Z' }]
    const failedTranscriptions = vi.fn(async () => kept)
    const retryTranscription = vi.fn(async () => ({ text: 'Recovered words.', accepted: true }))
    const discardFailedTranscription = vi.fn(async () => {
      kept = []
      return { ok: true as const }
    })
    initPlatformApi({ failedTranscriptions, retryTranscription, discardFailedTranscription } as unknown as PlatformApi)
    const place = vi.fn(async () => {
      expect(discardFailedTranscription).not.toHaveBeenCalled()
    })
    const list = jobsList()
    const { result } = renderHook(() => useTranscriptionRetry('transcript_1', 'idle', place, list.startJob))
    await waitFor(() => expect(result.current.count).toBe(1))
    expect(failedTranscriptions).toHaveBeenCalledWith('transcript_1')
    await act(async () => { await result.current.retry() })
    expect(place).toHaveBeenCalledWith('r1', 'Recovered words.')
    expect(discardFailedTranscription).toHaveBeenCalledWith('r1')
    expect(result.current.count).toBe(0)
    expect(result.current.error).toBe('')
    expect(list.jobs()).toEqual([expect.objectContaining({
      id: 'transcription-retry:transcript_1',
      type: 'transcription',
      sourceTabId: 'transcript:transcript_1',
      phase: 'complete',
      currentStep: 'Recovered 1 segment',
      log: ['Retrying 1 segment', 'Segment 1 of 1', 'Recovered 1 segment'],
    })])
  })

  it('retries each of two failures with its own retry id and places each text at its own marker', async () => {
    let kept = [{ retryId: 'r2', createdAt: '2026-11-09T10:05:00Z' }, { retryId: 'r1', createdAt: '2026-11-09T10:00:00Z' }]
    const retryTranscription = vi.fn(async (retryId: string) => ({ text: `text of ${retryId}`, accepted: true }))
    const discardFailedTranscription = vi.fn(async (retryId: string) => {
      kept = kept.filter((entry) => entry.retryId !== retryId)
      return { ok: true as const }
    })
    initPlatformApi({ failedTranscriptions: vi.fn(async () => kept), retryTranscription, discardFailedTranscription } as unknown as PlatformApi)
    const place = vi.fn(async () => undefined)
    const { result } = renderHook(() => useTranscriptionRetry('transcript_1', 'idle', place, jobsList().startJob))
    await waitFor(() => expect(result.current.count).toBe(2))
    await act(async () => { await result.current.retry() })
    expect(retryTranscription.mock.calls).toEqual([['r1'], ['r2']])
    expect(place.mock.calls).toEqual([['r1', 'text of r1'], ['r2', 'text of r2']])
    expect(result.current.count).toBe(0)
  })

  it('keeps the clip when the recovered text could not be placed', async () => {
    const discardFailedTranscription = vi.fn()
    initPlatformApi({
      failedTranscriptions: vi.fn(async () => [{ retryId: 'r1', createdAt: '1' }]),
      retryTranscription: vi.fn(async () => ({ text: 'Recovered words.', accepted: true })),
      discardFailedTranscription,
    } as unknown as PlatformApi)
    const place = vi.fn(async () => { throw new Error('transcript not saved') })
    const { result } = renderHook(() => useTranscriptionRetry('transcript_1', 'idle', place, jobsList().startJob))
    await waitFor(() => expect(result.current.count).toBe(1))
    await act(async () => { await result.current.retry() })
    expect(discardFailedTranscription).not.toHaveBeenCalled()
    expect(result.current.count).toBe(1)
    expect(result.current.error).toBe('Retry failed: transcript not saved')
  })

  it('reports a retry that fails again and keeps the chunk listed', async () => {
    const discardFailedTranscription = vi.fn()
    initPlatformApi({
      failedTranscriptions: vi.fn(async () => [{ retryId: 'r1', createdAt: '1' }]),
      // What the preload invoke wrapper delivers for main's "whisper-cli: not found" throw.
      retryTranscription: vi.fn(async () => { throw new Error('whisper-cli: not found') }),
      discardFailedTranscription,
    } as unknown as PlatformApi)
    const list = jobsList()
    const { result } = renderHook(() => useTranscriptionRetry('transcript_1', 'idle', vi.fn(async () => undefined), list.startJob))
    await waitFor(() => expect(result.current.count).toBe(1))
    await act(async () => { await result.current.retry() })
    expect(result.current.error).toBe('Retry failed: whisper-cli: not found')
    expect(result.current.count).toBe(1)
    expect(discardFailedTranscription).not.toHaveBeenCalled()
    expect(list.jobs()).toEqual([expect.objectContaining({ phase: 'error', currentStep: 'Recovered 0 segments · 1 failed again' })])
  })

  it('has nothing to retry without the desktop bridge', async () => {
    initPlatformApi({} as PlatformApi)
    const { result } = renderHook(() => useTranscriptionRetry('transcript_1', 'idle', vi.fn(async () => undefined), jobsList().startJob))
    await waitFor(() => expect(result.current.count).toBe(0))
  })
})
