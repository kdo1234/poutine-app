import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { SpeechJournalSegment } from './speechJournalRecovery'
import { useSpeechJournalRecovery } from './useSpeechJournalRecovery'

afterEach(() => { initPlatformApi(null as unknown as PlatformApi) })

describe('useSpeechJournalRecovery (E2, iOS)', () => {
  it('recovers on launch once the vault is ready, and again on foreground resume', async () => {
    let journal = [{ recordingId: 'rec-1', ownerId: 'transcript_a', index: 0, text: 'Recovered after the kill.', recordedAt: 1 }]
    const pendingSpeechJournal = vi.fn(async () => journal)
    const acknowledgeSpeechJournal = vi.fn(async (recordingId: string, throughIndex: number) => {
      journal = journal.filter((segment) => segment.recordingId !== recordingId || segment.index > throughIndex)
    })
    initPlatformApi({ pendingSpeechJournal, acknowledgeSpeechJournal } as unknown as PlatformApi)
    const committed: string[] = []
    const options = {
      enabled: false,
      transcript: () => ({ text: committed.join(' ') }),
      commit: async (_ownerId: string, segment: SpeechJournalSegment) => { committed.push(segment.text) },
    }
    const { rerender } = renderHook((props) => useSpeechJournalRecovery(props), { initialProps: options })
    expect(pendingSpeechJournal).not.toHaveBeenCalled()
    rerender({ ...options, enabled: true })
    await waitFor(() => expect(committed).toEqual(['Recovered after the kill.']))
    expect(acknowledgeSpeechJournal).toHaveBeenCalledWith('rec-1', 0)

    // Finals journaled while suspended in the background, then a resume.
    journal = [{ recordingId: 'rec-2', ownerId: 'transcript_a', index: 0, text: 'Said while locked.', recordedAt: 2 }]
    window.dispatchEvent(new Event('poutineAppForeground'))
    await waitFor(() => expect(committed).toEqual(['Recovered after the kill.', 'Said while locked.']))
  })
})
