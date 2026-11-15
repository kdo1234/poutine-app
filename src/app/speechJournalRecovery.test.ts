// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import journalContract from '../../shared/contracts/speech-journal/journal-cases.json' with { type: 'json' }
import { appendLiveSegment } from '../domain/transcriptText'
import {
  committedSpeechSegment,
  recoverSpeechJournal,
  speechSegmentsWith,
  type SpeechJournalSegment,
} from './speechJournalRecovery'

// E2 background-recording durability: iOS journals every streaming final
// natively (SpeechTranscriptJournal.swift, text only). If iOS kills the app
// before the web view committed them, the next launch recovers them into the
// transcript — idempotently, keyed by recording id + segment index, which the
// transcript file itself records (`speechSegments`) in the save that appends.

/** In-memory stand-in with the native journal's semantics (checked against the shared contract cases below). */
function fakeNativeJournal() {
  let segments: SpeechJournalSegment[] = []
  const nextIndex = new Map<string, number>()
  const list = (excluding: readonly string[] = []) => segments.filter((segment) => !excluding.includes(segment.recordingId))
  return {
    append(recordingId: string, ownerId: string, text: string) {
      // Indexes keep counting after an acknowledgement, as the native journal's do.
      const index = nextIndex.get(recordingId) ?? 0
      nextIndex.set(recordingId, index + 1)
      segments.push({ recordingId, ownerId, index, text, recordedAt: 1_000 + index })
      return index
    },
    pending: vi.fn(async (excluding?: readonly string[]) => list(excluding)),
    acknowledge: vi.fn(async (recordingId: string, throughIndex: number) => {
      segments = segments.filter((segment) => segment.recordingId !== recordingId || segment.index > throughIndex)
    }),
    get segments() { return segments },
  }
}

type JournalStep =
  | { op: 'append'; recordingId: string; ownerId: string; text: string; index: number }
  | { op: 'acknowledge'; recordingId: string; throughIndex: number }
  | { op: 'pending'; excluding?: string[]; expect: Array<Omit<SpeechJournalSegment, 'recordedAt'>> }

describe('fakeNativeJournal keeps the native journal contract', () => {
  // The native journal replays the same cases (ios/PoutineSpeechCore SpeechTranscriptJournalTests).
  it.each(journalContract.cases as Array<{ name: string; steps: JournalStep[] }>)('$name', async ({ steps }) => {
    const native = fakeNativeJournal()
    for (const step of steps) {
      if (step.op === 'append') expect(native.append(step.recordingId, step.ownerId, step.text)).toBe(step.index)
      else if (step.op === 'acknowledge') await native.acknowledge(step.recordingId, step.throughIndex)
      else {
        const listed = (await native.pending(step.excluding))
          .map(({ recordingId, ownerId, index, text }) => ({ recordingId, ownerId, index, text }))
          .sort((a, b) => a.recordingId.localeCompare(b.recordingId) || a.index - b.index)
        expect(listed).toEqual(step.expect)
      }
    }
  })
})

/** A vault transcript file: text and journal marker written together, durable once `commit` resolves. */
function vaultTranscript(initial: string, speechSegments: Record<string, unknown> = {}) {
  const state = { text: initial, speechSegments, saves: 0 }
  return {
    state,
    transcript: () => ({ text: state.text, speechSegments: state.speechSegments }),
    commit: vi.fn(async (_ownerId: string, segment: SpeechJournalSegment) => {
      // As the app appends: number words normalized (appendLiveSegment), index recorded in the same save.
      state.text = appendLiveSegment(state.text, segment.text, ' ')?.nextTranscript ?? state.text
      state.speechSegments = speechSegmentsWith(state.speechSegments, { recordingId: segment.recordingId, segmentIndex: segment.index })
      state.saves += 1
    }),
  }
}

describe('recoverSpeechJournal', () => {
  it('recovers finals the web view never committed after iOS killed the app mid-recording', async () => {
    const native = fakeNativeJournal()
    const vault = vaultTranscript('Earlier notes.')
    // Recording in the background: native journals three finals, the
    // suspended web view commits none of them, then iOS kills the app.
    native.append('rec-1', 'transcript_a', 'We ship on Friday.')
    native.append('rec-1', 'transcript_a', 'Riley owns the release notes.')
    native.append('rec-1', 'transcript_a', 'Alex books the room.')

    // Next launch.
    const outcome = await recoverSpeechJournal({ pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit: vault.commit })
    expect(outcome).toEqual({ recovered: 3, alreadyCommitted: 0, waiting: 0 })
    expect(vault.state.text).toBe('Earlier notes. We ship on Friday. Riley owns the release notes. Alex books the room.')
    expect(vault.state.speechSegments).toEqual({ 'rec-1': 2 })
    expect(native.acknowledge).toHaveBeenCalledWith('rec-1', 2)
    expect(native.segments).toEqual([])
  })

  it('never appends a segment the transcript file records, however its text reads (no device ledger)', async () => {
    const native = fakeNativeJournal()
    native.append('rec-1', 'transcript_a', 'Yes.')
    native.append('rec-1', 'transcript_a', 'Yes.')
    // Segment 0 was saved (text and marker in one write); the app died before the ack.
    const vault = vaultTranscript('Is it done? Yes.', { 'rec-1': 0 })
    await recoverSpeechJournal({ pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit: vault.commit })
    // Only segment 1 is new: a genuinely repeated "Yes." survives.
    expect(vault.state.text).toBe('Is it done? Yes. Yes.')
    expect(native.segments).toEqual([])
  })

  it('a transcript saved before markers existed: a segment already ending it matches in its saved (number-normalized) form', async () => {
    const native = fakeNativeJournal()
    native.append('rec-1', 'transcript_a', 'We need twenty five chairs.')
    native.append('rec-1', 'transcript_a', 'Second point.')
    // "twenty five" was saved as "25": the raw text would not match and be appended again.
    const vault = vaultTranscript('Intro.\n\nWe need 25 chairs.')
    const outcome = await recoverSpeechJournal({ pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit: vault.commit })
    expect(outcome).toEqual({ recovered: 1, alreadyCommitted: 1, waiting: 0 })
    expect(vault.state.text).toBe('Intro.\n\nWe need 25 chairs. Second point.')
  })

  it('is idempotent: running recovery twice commits once', async () => {
    const native = fakeNativeJournal()
    native.append('rec-1', 'transcript_a', 'Only once.')
    const vault = vaultTranscript('')
    const deps = { pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit: vault.commit }
    await recoverSpeechJournal(deps)
    await recoverSpeechJournal(deps)
    expect(vault.state.text).toBe('Only once.')
    expect(vault.state.saves).toBe(1)
  })

  it('an acknowledgement lost after the save does not duplicate on the next launch', async () => {
    const native = fakeNativeJournal()
    native.append('rec-1', 'transcript_a', 'Kept once.')
    native.acknowledge.mockImplementationOnce(async () => { throw new Error('killed before ack') })
    const vault = vaultTranscript('')
    const deps = { pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit: vault.commit }
    await recoverSpeechJournal(deps).catch(() => undefined)
    await recoverSpeechJournal(deps)
    expect(vault.state.text).toBe('Kept once.')
    expect(native.segments).toEqual([])
  })

  it('leaves a recording waiting while its transcript can not be read, and a busy one (streaming, or a save in flight)', async () => {
    const native = fakeNativeJournal()
    native.append('rec-live', 'transcript_a', 'Streaming now.')
    native.append('rec-saving', 'transcript_a', 'Saving now.')
    native.append('rec-old', 'transcript_missing', 'Later.')
    const commit = vi.fn(async () => undefined)
    const outcome = await recoverSpeechJournal({
      pending: native.pending,
      acknowledge: native.acknowledge,
      transcript: async (ownerId) => ownerId === 'transcript_a' ? { text: '' } : null,
      commit,
      busy: (recordingId) => recordingId === 'rec-live' || recordingId === 'rec-saving',
    })
    expect(outcome).toEqual({ recovered: 0, alreadyCommitted: 0, waiting: 3 })
    expect(commit).not.toHaveBeenCalled()
    expect(native.acknowledge).not.toHaveBeenCalled()
    expect(native.segments).toHaveLength(3)
  })

  it('a failed save leaves the rest of that recording pending (never acknowledged)', async () => {
    const native = fakeNativeJournal()
    native.append('rec-1', 'transcript_a', 'A.')
    native.append('rec-1', 'transcript_a', 'B.')
    const vault = vaultTranscript('')
    const commit = vi.fn(async (ownerId: string, segment: SpeechJournalSegment) => {
      if (segment.text === 'B.') throw new Error('disk full')
      await vault.commit(ownerId, segment)
    })
    const outcome = await recoverSpeechJournal({ pending: native.pending, acknowledge: native.acknowledge, transcript: vault.transcript, commit })
    expect(outcome.recovered).toBe(1)
    expect(native.acknowledge).toHaveBeenCalledWith('rec-1', 0)
    expect(native.segments.map((segment) => segment.text)).toEqual(['B.'])
  })

  it('keeps the highest index per recording', () => {
    const marked = speechSegmentsWith(speechSegmentsWith({ other: 4 }, { recordingId: 'rec-1', segmentIndex: 3 }), { recordingId: 'rec-1', segmentIndex: 1 })
    expect(marked).toEqual({ other: 4, 'rec-1': 3 })
    expect(committedSpeechSegment(marked, 'rec-1')).toBe(3)
    expect(committedSpeechSegment(marked, 'rec-2')).toBe(-1)
    expect(committedSpeechSegment({ 'rec-1': 'x' }, 'rec-1')).toBe(-1)
  })
})
