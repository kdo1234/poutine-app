// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { liveTranscriptChunkSilenceMs, liveTranscriptSilenceThreshold } from './runtimeConfig'
import { LiveStreamingTranscriptSession, LiveTaskSuggestionScheduler, LiveTranscriptChunkController, LiveTranscriptSegmentMeter, type LiveTranscriptChunkControllerDeps } from './liveTranscriptController'
import { deferred } from '../test/recordFixtures'

type Result = { text: string; accepted: boolean; reason?: string }

function chunk(transcriptId: string, text: string, peak = 1) {
  return {
    transcriptId,
    vaultPath: '/vault',
    retryId: `poutine-speech-${text}`,
    blob: new Blob([text], { type: 'audio/test' }),
    mimeType: 'audio/test',
    peak,
  }
}



function controller(options: Partial<{
  transcribe: (bytes: Uint8Array, mimeType: string, context: { transcriptId: string }) => Promise<Result>
  appendAccepted: (transcriptId: string, text: string, recognizedAt: number, vaultPath: string) => Promise<void> | void
  appendFailed: NonNullable<LiveTranscriptChunkControllerDeps<Result>['appendFailed']>
  audioLevelAvailable: () => boolean
}> = {}) {
  const notices: Array<{ transcriptId: string; kind: string; message: string }> = []
  const transcribingStates: Array<{ transcriptId: string; transcribing: boolean }> = []
  const errors: unknown[] = []
  const instance = new LiveTranscriptChunkController<Result>({
    transcribe: options.transcribe ?? (async (bytes) => ({ text: new TextDecoder().decode(bytes), accepted: true })),
    accepted: (result) => result.accepted,
    resultText: (result) => result.text,
    resultReason: (result) => result.reason,
    appendAccepted: options.appendAccepted ?? vi.fn(),
    appendFailed: options.appendFailed,
    now: () => 100,
    audioLevelAvailable: options.audioLevelAvailable ?? (() => false),
    setTranscribing: (transcriptId, transcribing) => transcribingStates.push({ transcriptId, transcribing }),
    setNotice: (transcriptId, notice) => notices.push({ transcriptId, ...notice }),
    reportError: (error) => errors.push(error),
  })
  return { instance, notices, transcribingStates, errors }
}

describe('LiveTranscriptSegmentMeter', () => {
  it('uses the same silence and max-duration rotation state for all audio sources', () => {
    let now = 1000
    const meter = new LiveTranscriptSegmentMeter(now, () => now)

    expect(meter.consumeSlice(liveTranscriptSilenceThreshold + 0.1, true)).toMatchObject({
      hasSound: true,
      shouldRotate: false,
    })
    meter.consumeSlice(0, true)
    now += liveTranscriptChunkSilenceMs
    expect(meter.consumeSlice(0, true)).toMatchObject({
      hasSound: true,
      shouldRotate: true,
    })
  })
})

describe('LiveTranscriptChunkController', () => {
  it('serializes native chunk transcription without dropping the next chunk', async () => {
    const first = deferred<Result>()
    const calls: string[] = []
    const appended: string[] = []
    const { instance } = controller({
      transcribe: async (bytes) => {
        const text = new TextDecoder().decode(bytes)
        calls.push(text)
        return text === 'first' ? first.promise : { text, accepted: true }
      },
      appendAccepted: (_id, text) => {
        appended.push(text)
      },
    })

    instance.queue(chunk('transcript-1', 'first'), { serializeTranscription: true })
    instance.queue(chunk('transcript-1', 'second'), { serializeTranscription: true })
    await vi.waitFor(() => expect(calls).toEqual(['first']))

    first.resolve({ text: 'first', accepted: true })
    await vi.waitFor(() => expect(calls).toEqual(['first', 'second']))
    await vi.waitFor(() => expect(appended).toEqual(['first', 'second']))
  })

  it('allows non-native chunks to transcribe concurrently but appends in queue order', async () => {
    const first = deferred<Result>()
    const second = deferred<Result>()
    const started: string[] = []
    const appended: string[] = []
    const { instance } = controller({
      transcribe: async (bytes) => {
        const text = new TextDecoder().decode(bytes)
        started.push(text)
        return text === 'first' ? first.promise : second.promise
      },
      appendAccepted: async (_id, text) => {
        appended.push(text)
      },
    })

    instance.queue(chunk('transcript-1', 'first'), { serializeTranscription: false })
    instance.queue(chunk('transcript-1', 'second'), { serializeTranscription: false })
    // Both chunks must be transcribing concurrently before either resolves,
    // otherwise this test cannot observe completion-order appends.
    await vi.waitFor(() => expect([...started].sort()).toEqual(['first', 'second']))

    second.resolve({ text: 'second', accepted: true })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(appended).toEqual([])

    first.resolve({ text: 'first', accepted: true })
    await vi.waitFor(() => expect(appended).toEqual(['first', 'second']))
  })

  it('tells the transcriber which transcript a chunk belongs to (retry owner, E2)', async () => {
    const transcribe = vi.fn(async () => ({ text: 'hi', accepted: true }))
    const { instance } = controller({ transcribe })
    instance.queue(chunk('transcript-7', 'hi'), { serializeTranscription: false })
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledWith(expect.any(Uint8Array), 'audio/test', { transcriptId: 'transcript-7', retryId: 'poutine-speech-hi' }))
  })

  it('reports rejected speech chunks without appending them', async () => {
    const appendAccepted = vi.fn()
    const { instance, notices, transcribingStates } = controller({
      transcribe: async () => ({ text: '', accepted: false, reason: 'No speech recognized.' }),
      appendAccepted,
    })

    instance.queue(chunk('transcript-1', 'silence'), { serializeTranscription: false })

    await vi.waitFor(() => expect(notices.at(-1)).toMatchObject({ transcriptId: 'transcript-1', kind: 'ignored', message: 'No speech recognized.' }))
    expect(transcribingStates).toContainEqual({ transcriptId: 'transcript-1', transcribing: true })
    expect(transcribingStates).toContainEqual({ transcriptId: 'transcript-1', transcribing: false })
    expect(appendAccepted).not.toHaveBeenCalled()
  })

  it('drains: waits for every queued chunk to be appended, bounded by a timeout', async () => {
    const slow = deferred<Result>()
    const appended: string[] = []
    const { instance } = controller({
      transcribe: async (bytes) => {
        const text = new TextDecoder().decode(bytes)
        return text === 'slow' ? slow.promise : { text, accepted: true }
      },
      appendAccepted: (_id, text, _at, vaultPath) => { appended.push(`${vaultPath}:${text}`) },
    })
    instance.queue(chunk('transcript-1', 'fast'), { serializeTranscription: false })
    expect(await instance.drain(1000)).toBe(true)
    expect(appended).toEqual(['/vault:fast'])

    instance.queue(chunk('transcript-1', 'slow'), { serializeTranscription: false })
    expect(await instance.drain(20)).toBe(false)
    const draining = instance.drain(1000)
    slow.resolve({ text: 'slow', accepted: true })
    expect(await draining).toBe(true)
    expect(appended).toEqual(['/vault:fast', '/vault:slow'])
  })

  it('marks a failed chunk in its own append slot, between the chunks around it', async () => {
    const events: string[] = []
    const { instance, errors } = controller({
      transcribe: async (bytes) => {
        const text = new TextDecoder().decode(bytes)
        if (text === 'broken') throw new Error('whisper offline')
        return { text, accepted: true }
      },
      appendAccepted: (_id, text) => { events.push(text) },
      appendFailed: (failed) => { events.push(`[failed ${failed.retryId}]`) },
    })
    instance.queue(chunk('transcript-1', 'before'), { serializeTranscription: false })
    instance.queue(chunk('transcript-1', 'broken'), { serializeTranscription: false })
    instance.queue(chunk('transcript-1', 'after'), { serializeTranscription: false })
    expect(await instance.drain(1000)).toBe(true)
    expect(events).toEqual(['before', '[failed poutine-speech-broken]', 'after'])
    expect(errors).toHaveLength(1)
  })

  it('skips quiet chunks when audio levels are available', async () => {
    const transcribe = vi.fn()
    const { instance, notices } = controller({
      transcribe,
      audioLevelAvailable: () => true,
    })

    instance.queue(chunk('transcript-1', 'quiet', 0), { serializeTranscription: false })

    await vi.waitFor(() => expect(notices.at(-1)).toMatchObject({ kind: 'ignored', message: 'Skipped a quiet chunk.' }))
    expect(transcribe).not.toHaveBeenCalled()
  })
})

describe('LiveStreamingTranscriptSession', () => {
  function session() {
    const commits: Array<{ transcriptId: string; text: string; recognizedAt: number }> = []
    const partials: Array<{ transcriptId: string; text: string }> = []
    let now = 1000
    const instance = new LiveStreamingTranscriptSession('transcript-1', {
      commit: (transcriptId, text, recognizedAt) => commits.push({ transcriptId, text, recognizedAt }),
      partial: (transcriptId, text) => partials.push({ transcriptId, text }),
      now: () => now,
    })
    return { instance, commits, partials, advance: (ms: number) => { now += ms } }
  }

  it('commits only finals while partials give display feedback', () => {
    const { instance, commits, partials } = session()

    instance.handleResult('hello', false)
    instance.handleResult('hello world', false)
    expect(commits).toEqual([])
    expect(partials.map((partial) => partial.text)).toEqual(['hello', 'hello world'])

    instance.handleResult('hello world.', true)
    expect(commits).toEqual([{ transcriptId: 'transcript-1', text: 'hello world.', recognizedAt: 1000 }])
    expect(instance.hasPendingPartial()).toBe(false)
  })

  it('clears the ghost text when a final commits or the recognizer sends an empty volatile (E2)', () => {
    const { instance, partials } = session()

    instance.handleResult('Riley will', false)
    instance.handleResult('Riley will review.', true)
    instance.handleResult('uh', false)
    instance.handleResult('', false)

    expect(partials.map((partial) => partial.text)).toEqual(['Riley will', '', 'uh', ''])
  })

  it('flushes a trailing partial when the session stops', () => {
    const { instance, commits, advance } = session()

    instance.handleResult('first segment done.', true)
    advance(500)
    instance.handleResult('and a trailing', false)
    expect(instance.hasPendingPartial()).toBe(true)

    instance.flushPending()
    expect(commits.map((commit) => commit.text)).toEqual(['first segment done.', 'and a trailing'])
    expect(instance.hasPendingPartial()).toBe(false)

    instance.flushPending()
    expect(commits).toHaveLength(2)
  })

  it('flushes the pending partial when the recognizer restarts after an error', () => {
    const { instance, commits } = session()

    instance.handleResult('words before the error', false)
    instance.handleError()
    expect(commits.map((commit) => commit.text)).toEqual(['words before the error'])

    instance.handleError()
    expect(commits).toHaveLength(1)
  })

  it('commits genuinely repeated speech from consecutive finals', () => {
    const { instance, commits } = session()

    instance.handleResult('Yes.', true)
    instance.handleResult('Yes.', true)
    instance.handleResult('so', true)

    expect(commits.map((commit) => commit.text)).toEqual(['Yes.', 'Yes.', 'so'])
  })

  it('dedupes a final only against the partial flushed just before it', () => {
    const { instance, commits } = session()

    instance.handleResult('I think', false)
    instance.handleError()
    instance.handleResult('I think we should ship it.', true)
    instance.handleResult('I think so too.', true)

    expect(commits.map((commit) => commit.text)).toEqual(['I think', 'we should ship it.', 'I think so too.'])
  })

  it('drops a final that exactly repeats the flushed partial', () => {
    const { instance, commits } = session()

    instance.handleResult('Yes.', false)
    instance.flushPending()
    instance.handleResult('yes', true)
    instance.handleResult('Yes.', true)

    expect(commits.map((commit) => commit.text)).toEqual(['Yes.', 'Yes.'])
  })

  it('passes the native journal key of a final to commit, and acknowledges finals that add nothing (E2)', () => {
    const commit = vi.fn()
    const acknowledge = vi.fn()
    const session = new LiveStreamingTranscriptSession('transcript-1', { commit, partial: vi.fn(), now: () => 5, acknowledge })
    session.handleResult('Hello there.', true, { recordingId: 'rec-1', segmentIndex: 0 })
    expect(commit).toHaveBeenCalledWith('transcript-1', 'Hello there.', 5, { recordingId: 'rec-1', segmentIndex: 0 })
    session.handleResult('  ', true, { recordingId: 'rec-1', segmentIndex: 1 })
    expect(acknowledge).toHaveBeenCalledWith({ recordingId: 'rec-1', segmentIndex: 1 })
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it('ignores empty partials and finals', () => {
    const { instance, commits, partials } = session()

    instance.handleResult('   ', false)
    instance.handleResult('', true)
    instance.flushPending()

    expect(commits).toEqual([])
    expect(partials).toEqual([])
    expect(instance.hasPendingPartial()).toBe(false)
  })
})

describe('LiveTaskSuggestionScheduler', () => {
  it('replaces pending task extraction with the latest transcript text', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const scheduler = new LiveTaskSuggestionScheduler({ delayMs: 100, run })

    scheduler.schedule('transcript-1', 'old text')
    scheduler.schedule('transcript-1', 'new text')
    vi.advanceTimersByTime(100)

    expect(run).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith('transcript-1', 'new text')
    vi.useRealTimers()
  })

  it('can clear pending task extraction without running it', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const scheduler = new LiveTaskSuggestionScheduler({ delayMs: 100, run })

    scheduler.schedule('transcript-1', 'text')
    scheduler.clear()
    vi.advanceTimersByTime(100)

    expect(run).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('keeps one pending run per transcript: a second transcript never cancels the first (APP-2)', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const scheduler = new LiveTaskSuggestionScheduler({ delayMs: 100, run })

    scheduler.schedule('transcript-a', 'A text')
    vi.advanceTimersByTime(50)
    scheduler.schedule('transcript-b', 'B text')
    vi.advanceTimersByTime(50)
    expect(run.mock.calls).toEqual([['transcript-a', 'A text']])
    scheduler.clear('transcript-b')
    vi.advanceTimersByTime(100)
    expect(run.mock.calls).toEqual([['transcript-a', 'A text']])
    vi.useRealTimers()
  })
})
