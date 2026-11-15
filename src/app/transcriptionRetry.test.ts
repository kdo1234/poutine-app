// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { failedTranscriptionSummary, retryFailedTranscriptions } from './transcriptionRetry'

// E2: "Retry transcription" on a transcript whose desktop (Whisper) chunk failed.

function harness(retry: (retryId: string) => Promise<{ text: string; accepted?: boolean; reason?: string }>) {
  const events: string[] = []
  const place = vi.fn(async (retryId: string, text: string) => { events.push(`place ${retryId}:${text}`) })
  const discard = vi.fn(async (retryId: string) => { events.push(`discard ${retryId}`) })
  const progress: Array<[number, number]> = []
  const onProgress = (done: number, total: number) => { progress.push([done, total]) }
  return { events, progress, place, discard, onProgress, retry: vi.fn(retry) }
}

describe('retryFailedTranscriptions', () => {
  it('re-runs every failed chunk oldest first, puts its text at its place, and discards the audio only after', async () => {
    const h = harness(async (retryId) => ({ text: `text of ${retryId}`, accepted: true }))
    const outcome = await retryFailedTranscriptions({
      items: [{ retryId: 'b', createdAt: '2026-09-26T10:00:02Z' }, { retryId: 'a', createdAt: '2026-09-26T10:00:01Z' }],
      retry: h.retry,
      place: h.place,
      discard: h.discard,
      onProgress: h.onProgress,
    })
    expect(h.events).toEqual(['place a:text of a', 'discard a', 'place b:text of b', 'discard b'])
    expect(h.progress).toEqual([[0, 2], [1, 2]])
    expect(outcome).toEqual({ recovered: 2, failed: 0 })
  })

  it('a no-speech result clears its place and is done; a failure keeps going', async () => {
    const h = harness(async (retryId) => {
      if (retryId === 'bad') throw new Error('whisper-cli: not found')
      return retryId === 'quiet' ? { text: '', accepted: false, reason: 'no-speech' } : { text: 'Words.', accepted: true }
    })
    const outcome = await retryFailedTranscriptions({
      items: [{ retryId: 'bad', createdAt: '1' }, { retryId: 'quiet', createdAt: '2' }, { retryId: 'good', createdAt: '3' }],
      retry: h.retry,
      place: h.place,
      discard: h.discard,
      onProgress: h.onProgress,
    })
    expect(h.events).toEqual(['place quiet:', 'discard quiet', 'place good:Words.', 'discard good'])
    expect(outcome).toEqual({ recovered: 2, failed: 1, error: 'whisper-cli: not found' })
  })

  it('keeps the audio when the retry is rejected again (low confidence) or its text could not be saved', async () => {
    const h = harness(async (retryId) => (retryId === 'unsure'
      ? { text: 'mumble', accepted: false, reason: 'Ignored low-confidence transcript.' }
      : { text: 'Words.', accepted: true }))
    h.place.mockImplementation(async (retryId) => { if (retryId === 'unsaved') throw new Error('The transcript could not be saved.') })
    const outcome = await retryFailedTranscriptions({
      items: [{ retryId: 'unsure', createdAt: '1' }, { retryId: 'unsaved', createdAt: '2' }],
      retry: h.retry,
      place: h.place,
      discard: h.discard,
      onProgress: h.onProgress,
    })
    expect(h.place).toHaveBeenCalledTimes(1)
    expect(h.discard).not.toHaveBeenCalled()
    expect(outcome).toEqual({ recovered: 0, failed: 2, error: 'Ignored low-confidence transcript.' })
  })
})

describe('failedTranscriptionSummary', () => {
  it('names how many chunks failed', () => {
    expect(failedTranscriptionSummary(1)).toBe('1 audio segment failed to transcribe.')
    expect(failedTranscriptionSummary(3)).toBe('3 audio segments failed to transcribe.')
  })
})
