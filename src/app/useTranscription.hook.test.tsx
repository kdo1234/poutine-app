import { act, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { TranscriptRecord } from '../domain/types'
import type { ObjectEditorState, WorkspacePanel } from './types'
import { speechSystemDownloadMessage } from '../domain/speechModelDownload'
import { useTranscription, type UseTranscriptionDeps } from './useTranscription'
import { resetAppNoticesForTest, showAppError, useAppNotices } from './appNoticeStore'
import { deferred } from '../test/recordFixtures'
import { shownAppError } from '../test/shownAppError'
import { at } from '../test/at';

type Track = { stop: ReturnType<typeof vi.fn> }

function fakeStream() {
  const tracks: Track[] = [{ stop: vi.fn() }]
  return { stream: { getTracks: () => tracks } as unknown as MediaStream, tracks }
}



class FakeMediaRecorder {
  static throwOnConstruct = false
  /** Hand each stopped recorder one chunk of audio (the live chunk path transcribes it). */
  static emitDataOnStop = false
  static isTypeSupported() { return true }
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() {
    if (FakeMediaRecorder.throwOnConstruct) throw new Error('MediaRecorder unsupported')
  }
  start() { this.state = 'recording' }
  requestData() {}
  stop() {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    if (FakeMediaRecorder.emitDataOnStop) this.ondataavailable?.({ data: new Blob(['audio']) })
    this.onstop?.()
  }
}

const transcriptRecord = { id: 'transcript-1', transcript: '' } as unknown as TranscriptRecord

function deps(overrides: Partial<UseTranscriptionDeps> = {}): UseTranscriptionDeps {
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    transcriptBackend: 'whisper-cpp',
    transcriptLanguage: 'en',
    transcriptOnDeviceOnly: false,
    transcriptById: new Map([[transcriptRecord.id, transcriptRecord]]),
    workspacePanelsRef: { current: [] as WorkspacePanel[] },
    focusedWorkspacePanelId: '',
    activeRightWorkspaceTabIds: [],
    activeWorkspaceTabId: '',
    showAppError: vi.fn(),
    publishJobs: vi.fn(),
    draftFieldRef: <T,>(_key: string, _field: string, fallback: T) => fallback,
    patchDraft: vi.fn(),
    saveTranscriptDraft: vi.fn(),
    saveTranscriptDraftById: vi.fn(),
    loadTranscript: vi.fn(async () => null),
    transcriptEditorState: () => ({ valid: true } as unknown as ObjectEditorState),
    callOfficialTaskExtractor: vi.fn(),
    showServerConnectionError: vi.fn(),
    ...overrides,
  }
}

/** Saves report nothing until `persist()`: the last save's write lands only then. */
function holdTranscriptSaves(hookDeps: UseTranscriptionDeps) {
  const held = { persist: () => undefined as void }
  vi.mocked(hookDeps.saveTranscriptDraftById).mockImplementation((_id, _overrides, callbacks) => {
    held.persist = () => callbacks?.onPersisted?.()
    return true
  })
  return held
}

let getUserMedia: ReturnType<typeof vi.fn>
const originalMediaRecorder = globalThis.MediaRecorder
const originalMediaDevices = navigator.mediaDevices

beforeEach(() => {
  FakeMediaRecorder.throwOnConstruct = false
  FakeMediaRecorder.emitDataOnStop = false
  globalThis.MediaRecorder = FakeMediaRecorder as unknown as typeof MediaRecorder
  getUserMedia = vi.fn()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  initPlatformApi({ transcribeAudio: vi.fn(async () => ({ text: '', accepted: false })) } as unknown as PlatformApi)
})

afterEach(() => {
  globalThis.MediaRecorder = originalMediaRecorder
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices })
  initPlatformApi(null as unknown as PlatformApi)
})

describe('useTranscription start/stop races', () => {
  it('starts dictation only once when start is clicked twice during the permission prompt', async () => {
    const pending = deferred<MediaStream>()
    getUserMedia.mockReturnValue(pending.promise)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => {
      void result.current.startRecording()
      void result.current.startRecording()
    })
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    const { stream } = fakeStream()
    await act(async () => { pending.resolve(stream) })
    expect(result.current.recording).toBe(true)
  })

  it('gives each chat composer its own dictation from the owner (R25)', async () => {
    const { stream } = fakeStream()
    getUserMedia.mockResolvedValue(stream)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))
    const idle = result.current.composerDictation('chat_a', { onlyOpenChat: false })
    expect(idle).toMatchObject({ recording: false, transcribing: false, transcribedText: '', sendAfterTranscript: false })
    expect(render(<>{idle.readout}</>).container).toBeEmptyDOMElement()

    await act(async () => { result.current.composerDictation('chat_a', { onlyOpenChat: false }).toggle() })
    expect(result.current.recording).toBe(true)
    const recordingA = result.current.composerDictation('chat_a', { onlyOpenChat: false })
    expect(recordingA.recording).toBe(true)
    render(<>{recordingA.readout}</>)
    expect(document.querySelector('.dictation-panel.is-recording')).toBeInTheDocument()
    // Another composer does not show chat A's recording, unless it is the only open chat.
    expect(result.current.composerDictation('chat_b', { onlyOpenChat: false }).recording).toBe(false)
    expect(result.current.composerDictation('chat_b', { onlyOpenChat: true }).recording).toBe(true)

    act(() => { result.current.composerDictation('chat_a', { onlyOpenChat: false }).submitDuringDictation() })
    expect(result.current.composerDictation('chat_a', { onlyOpenChat: false }).sendAfterTranscript).toBe(true)
    act(() => { result.current.composerDictation('chat_a', { onlyOpenChat: false }).clearSendAfterTranscript() })
    expect(result.current.composerDictation('chat_a', { onlyOpenChat: false }).sendAfterTranscript).toBe(false)
  })

  it('releases the microphone when dictation is torn down while getUserMedia is pending', async () => {
    const pending = deferred<MediaStream>()
    getUserMedia.mockReturnValue(pending.promise)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { void result.current.startRecording() })
    await act(async () => { await result.current.stopAllTranscriptionActivity('vault-switch') })
    const { stream, tracks } = fakeStream()
    await act(async () => { pending.resolve(stream) })

    expect(at(tracks, 0).stop).toHaveBeenCalled()
    expect(result.current.recording).toBe(false)
  })

  it('releases the microphone when dictation setup throws after getUserMedia', async () => {
    const { stream, tracks } = fakeStream()
    getUserMedia.mockResolvedValue(stream)
    FakeMediaRecorder.throwOnConstruct = true
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { await result.current.startRecording() })

    expect(at(tracks, 0).stop).toHaveBeenCalled()
    expect(result.current.recording).toBe(false)
  })

  it('starts a live transcript only once when start is clicked twice during the permission prompt', async () => {
    const pending = deferred<MediaStream>()
    getUserMedia.mockReturnValue(pending.promise)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => {
      void result.current.startLiveTranscript(transcriptRecord)
      void result.current.startLiveTranscript(transcriptRecord)
    })
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    const { stream } = fakeStream()
    await act(async () => { pending.resolve(stream) })
    expect(result.current.liveTranscriptId).toBe('transcript-1')
  })

  it('releases the microphone when a live transcript is stopped while getUserMedia is pending', async () => {
    const pending = deferred<MediaStream>()
    getUserMedia.mockReturnValue(pending.promise)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { void result.current.startLiveTranscript(transcriptRecord) })
    await act(async () => { await result.current.stopAllTranscriptionActivity('vault-switch') })
    const { stream, tracks } = fakeStream()
    await act(async () => { pending.resolve(stream) })

    expect(at(tracks, 0).stop).toHaveBeenCalled()
    expect(result.current.liveTranscriptId).toBe('')
  })

  it('releases the microphone when live transcript setup throws after getUserMedia', async () => {
    const { stream, tracks } = fakeStream()
    getUserMedia.mockResolvedValue(stream)
    FakeMediaRecorder.throwOnConstruct = true
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    expect(at(tracks, 0).stop).toHaveBeenCalled()
    expect(result.current.liveTranscriptId).toBe('')
  })

  it('blocks dictation while a live transcript is recording instead of killing it', async () => {
    getUserMedia.mockImplementation(async () => fakeStream().stream)
    const hookDeps = deps()
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    expect(result.current.liveTranscriptId).toBe('transcript-1')

    await act(async () => { await result.current.startRecording() })

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(result.current.recording).toBe(false)
    expect(result.current.liveTranscriptId).toBe('transcript-1')
    expect(hookDeps.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'Dictation', message: 'Stop the live transcript before dictating.' }), { supersedes: 'transcription' })
  })
})

describe('useTranscription desktop chunks', () => {
  it('appends every chunk verbatim: the audio is disjoint, so a repeated "Yes." is real speech', async () => {
    FakeMediaRecorder.emitDataOnStop = true
    getUserMedia.mockImplementation(async () => fakeStream().stream)
    const transcribeAudio = vi.fn()
      .mockResolvedValueOnce({ text: 'We meet on Tuesday', accepted: true })
      .mockResolvedValueOnce({ text: 'Tuesday works for me.', accepted: true })
      .mockResolvedValue({ text: 'Yes.', accepted: true })
    initPlatformApi({ transcribeAudio } as unknown as PlatformApi)
    const drafts: Record<string, unknown> = {}
    const hookDeps = deps({
      draftFieldRef: <T,>(_key: string, field: string, fallback: T) => (field in drafts ? drafts[field] as T : fallback),
      patchDraft: vi.fn((_key: string, field: string, value: unknown) => { drafts[field] = value }),
    })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    // Each slice tick rotates (no level meter in jsdom): four chunks, then stop.
    await act(async () => { await vi.waitFor(() => expect(transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(4), { timeout: 2000 }) })
    await act(async () => { result.current.stopLiveTranscript() })
    await act(async () => { await vi.waitFor(() => expect(drafts.transcript).toMatch(/^We meet on Tuesday Tuesday works for me\. Yes\. Yes\./u)) })
    expect(result.current.liveTranscriptStateByTranscriptId['transcript-1']?.notice.message).not.toBe('Skipped repeated transcript text.')
  })
})

describe('useTranscription failed chunks (desktop Retry transcription)', () => {
  it('marks a failed chunk where it was recorded, and a retry puts its text there once saved', async () => {
    FakeMediaRecorder.emitDataOnStop = true
    getUserMedia.mockImplementation(async () => fakeStream().stream)
    const failedIds: string[] = []
    let call = 0
    const transcribeAudio = vi.fn(async (_bytes: Uint8Array, _mime: string, options: { retryId: string }) => {
      call += 1
      if (call === 2) {
        failedIds.push(options.retryId)
        throw new Error('whisper offline')
      }
      return { text: call === 1 ? 'Before the gap.' : 'After the gap.', accepted: true }
    })
    initPlatformApi({ transcribeAudio, failedTranscriptions: vi.fn(async () => failedIds.map((retryId) => ({ retryId, createdAt: '1' }))) } as unknown as PlatformApi)
    const drafts: Record<string, unknown> = {}
    const hookDeps = deps({
      draftFieldRef: <T,>(_key: string, field: string, fallback: T) => (field in drafts ? drafts[field] as T : fallback),
      patchDraft: vi.fn((_key: string, field: string, value: unknown) => { drafts[field] = value }),
    })
    let persist: (() => void) | undefined
    vi.mocked(hookDeps.saveTranscriptDraftById).mockImplementation((_id, _overrides, callbacks) => {
      persist = () => callbacks?.onPersisted?.()
      return true
    })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    await act(async () => { await vi.waitFor(() => expect(transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 2000 }) })
    await act(async () => { await result.current.stopAllTranscriptionActivity('view-reset') })
    expect(String(drafts.transcript)).toMatch(new RegExp(`^Before the gap\\. \\[untranscribed audio ${failedIds[0]}\\] After the gap\\.`, 'u'))

    let placed = false
    let placing: Promise<void> = Promise.resolve()
    await act(async () => { placing = result.current.placeRecoveredTranscriptText('transcript-1', at(failedIds, 0), 'In the gap.').then(() => { placed = true }) })
    expect(String(drafts.transcript)).toMatch(/^Before the gap\. In the gap\. After the gap\./u)
    // Resolves (so the kept audio may be deleted) only once the transcript is saved.
    expect(placed).toBe(false)
    await act(async () => { persist?.(); await placing })
    expect(placed).toBe(true)
  })
})

describe('useTranscription stop before a quit or vault switch', () => {
  function chunkHarness(transcribeAudio: ReturnType<typeof vi.fn>, overrides: Partial<UseTranscriptionDeps> = {}) {
    FakeMediaRecorder.emitDataOnStop = true
    getUserMedia.mockImplementation(async () => fakeStream().stream)
    initPlatformApi({ transcribeAudio } as unknown as PlatformApi)
    const drafts: Record<string, unknown> = {}
    const hookDeps = deps({
      draftFieldRef: <T,>(_key: string, field: string, fallback: T) => (field in drafts ? drafts[field] as T : fallback),
      patchDraft: vi.fn((_key: string, field: string, value: unknown) => { drafts[field] = value }),
      ...overrides,
    })
    return { drafts, hookDeps }
  }

  it('waits for the last chunk to be transcribed and appended before it resolves', async () => {
    const last = deferred<{ text: string; accepted: boolean }>()
    const transcribeAudio = vi.fn(() => last.promise)
    const { drafts, hookDeps } = chunkHarness(transcribeAudio)
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    await act(async () => { await vi.waitFor(() => expect(transcribeAudio).toHaveBeenCalled(), { timeout: 2000 }) })
    let stopped = false
    let stopping: Promise<unknown> = Promise.resolve()
    await act(async () => {
      stopping = result.current.stopAllTranscriptionActivity('app-quit').then(() => { stopped = true })
      await Promise.resolve()
    })
    expect(stopped).toBe(false)
    await act(async () => {
      last.resolve({ text: 'The last words before quitting.', accepted: true })
      await stopping
    })
    // Every queued chunk (the rotated ones and the one the stop handed over) is in by now.
    expect(String(drafts.transcript)).toMatch(/^The last words before quitting\./u)
    expect(String(drafts.transcript).split('The last words').length - 1).toBe(transcribeAudio.mock.calls.length)
    expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledWith('transcript-1', { transcript: 'The last words before quitting.' }, expect.anything())
  })

  it('never appends a chunk that finishes after its vault was switched away, nor makes up a transcript for it', async () => {
    const late = deferred<{ text: string; accepted: boolean }>()
    const transcribeAudio = vi.fn(() => late.promise)
    const { drafts, hookDeps } = chunkHarness(transcribeAudio)
    const { result, rerender } = renderHook((props: UseTranscriptionDeps) => useTranscription(props), { initialProps: hookDeps })
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    await act(async () => { await vi.waitFor(() => expect(transcribeAudio).toHaveBeenCalled(), { timeout: 2000 }) })
    // The drain gives up (bounded) while the chunk is still transcribing.
    await act(async () => { await result.current.stopAllTranscriptionActivity('vault-switch') })
    expect(hookDeps.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'Live transcript' }), { supersedes: 'transcription' })
    // The same transcript id is loaded in the next vault: only the vault binding keeps the text out.
    rerender({ ...hookDeps, vaultPath: '/other-vault' })
    await act(async () => {
      late.resolve({ text: 'Late words.', accepted: true })
      // The late reply is handled in microtasks; one macrotask turn is after all of them.
      await new Promise((resolve) => setImmediate(resolve))
    })
    expect(drafts.transcript).toBeUndefined()
    expect(hookDeps.saveTranscriptDraftById).not.toHaveBeenCalled()
  })

  it('refuses a late segment for a transcript that is neither loaded nor drafted', async () => {
    const { hookDeps } = chunkHarness(vi.fn(), { transcriptById: new Map() })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.placeRecoveredTranscriptText('transcript-gone', 'poutine-speech-gone', 'Stray words.').catch(() => undefined) })
    expect(hookDeps.patchDraft).not.toHaveBeenCalled()
    expect(hookDeps.saveTranscriptDraftById).not.toHaveBeenCalled()
  })
})

describe('useTranscription native streaming errors', () => {
  function installNativeStreamingApi() {
    const listeners: { result?: (data: { text: string; isFinal: boolean }) => void; error?: (data: { message: string; fatal?: boolean }) => void } = {}
    const api = {
      startSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      stopSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      onSpeechRecognitionResult: vi.fn((callback: NonNullable<typeof listeners.result>) => {
        listeners.result = callback
        return () => { listeners.result = undefined }
      }),
      onSpeechRecognitionError: vi.fn((callback: NonNullable<typeof listeners.error>) => {
        listeners.error = callback
        return () => { listeners.error = undefined }
      }),
    }
    initPlatformApi(api as unknown as PlatformApi)
    return { api, listeners }
  }

  it('does not start recognition while speech assets are downloading', async () => {
    const { api } = installNativeStreamingApi()
    const speechEngineAvailability = vi.fn(async () => ({ state: 'downloading' as const, reasonCode: 'assets-downloading' as const }))
    initPlatformApi(Object.assign(api, { speechEngineAvailability }) as unknown as PlatformApi)
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    expect(speechEngineAvailability).toHaveBeenCalled()
    expect(api.startSpeechRecognition).not.toHaveBeenCalled()
    expect(hookDeps.showAppError).not.toHaveBeenCalled()
    const notices = renderHook(() => useAppNotices())
    expect(notices.result.current.find((notice) => notice.key === 'speech-model-download')).toMatchObject({
      title: 'Speech model not installed',
      message: speechSystemDownloadMessage('mac', false),
      action: { kind: 'allow-speech-model-download', label: 'Allow download' },
    })
    expect(result.current.liveTranscriptId).toBe('')
    resetAppNoticesForTest()
  })

  it('keeps recording after a recoverable error but commits the pending partial', async () => {
    const { listeners } = installNativeStreamingApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    await act(async () => {
      listeners.result?.({ text: 'hello there', isFinal: false })
      listeners.error?.({ message: 'No speech detected', fatal: false })
    })

    expect(result.current.liveTranscriptId).toBe('transcript-1')
    expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledWith('transcript-1', { transcript: 'hello there' }, expect.anything())
  })

  it('stops the live transcript and reports the reason when native recognition fails fatally', async () => {
    const { api, listeners } = installNativeStreamingApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    await act(async () => {
      listeners.result?.({ text: 'last words', isFinal: false })
      listeners.error?.({ message: 'Siri and Dictation are disabled', fatal: true })
    })

    expect(result.current.liveTranscriptId).toBe('')
    expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledWith('transcript-1', { transcript: 'last words' }, expect.anything())
    expect(hookDeps.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'Live transcript', message: 'Siri and Dictation are disabled' }), { supersedes: 'transcription' })
    expect(api.stopSpeechRecognition).toHaveBeenCalled()
  })
})

describe('useTranscription background recording (E2)', () => {
  function installNativeApi() {
    const listeners: {
      result?: (data: { text: string; isFinal: boolean }) => void
      error?: (data: { message: string; fatal?: boolean }) => void
      state?: (data: { state: string; message?: string }) => void
    } = {}
    const api = {
      startSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      stopSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      startAudioTranscriptionRecording: vi.fn(async () => ({ ok: true as const })),
      stopAudioTranscriptionRecording: vi.fn(async () => ({ text: 'what I said before the call', accepted: true })),
      onSpeechRecognitionResult: vi.fn((callback: NonNullable<typeof listeners.result>) => {
        listeners.result = callback
        return () => { listeners.result = undefined }
      }),
      onSpeechRecognitionError: vi.fn((callback: NonNullable<typeof listeners.error>) => {
        listeners.error = callback
        return () => { listeners.error = undefined }
      }),
      onSpeechRecordingState: vi.fn((callback: NonNullable<typeof listeners.state>) => {
        listeners.state = callback
        return () => { listeners.state = undefined }
      }),
    }
    initPlatformApi(api as unknown as PlatformApi)
    return { api, listeners }
  }

  it('shows the live partial as ghost text and clears it when the final commits', async () => {
    const { listeners } = installNativeApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    await act(async () => { listeners.result?.({ text: 'Riley will review', isFinal: false }) })
    expect(result.current.liveTranscriptStateByTranscriptId['transcript-1']?.ghostText).toBe('Riley will review')

    await act(async () => { listeners.result?.({ text: 'Riley will review the notes.', isFinal: true }) })
    expect(result.current.liveTranscriptStateByTranscriptId['transcript-1']?.ghostText ?? '').toBe('')
    expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledWith('transcript-1', { transcript: 'Riley will review the notes.' }, expect.anything())
  })

  it('journals the recording natively and acknowledges each final once its transcript is saved (E2)', async () => {
    const { api, listeners } = installNativeApi()
    const acknowledgeSpeechJournal = vi.fn(async () => ({ ok: true }))
    Object.assign(api, { acknowledgeSpeechJournal, pendingSpeechJournal: vi.fn(async () => []) })
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const saves = holdTranscriptSaves(hookDeps)
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    const startOptions = (api.startSpeechRecognition.mock.calls[0] as unknown[])[0] as { recordingId?: string; ownerId?: string }
    expect(startOptions.ownerId).toBe('transcript-1')
    expect(startOptions.recordingId).toMatch(/^rec_/u)

    await act(async () => { listeners.result?.({ text: 'Saved only after the write.', isFinal: true, recordingId: startOptions.recordingId, segmentIndex: 0 } as never) })
    expect(acknowledgeSpeechJournal).not.toHaveBeenCalled()
    // The save that appends the final also records its segment in the transcript file.
    expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledWith('transcript-1', {
      transcript: 'Saved only after the write.',
      speechSegments: { [startOptions.recordingId as string]: 0 },
    }, expect.anything())
    await act(async () => { saves.persist() })
    expect(acknowledgeSpeechJournal).toHaveBeenCalledWith(startOptions.recordingId, 0)
  })

  it('never re-commits a final whose save is still in flight when the session ends on a fatal error', async () => {
    const { api, listeners } = installNativeApi()
    let journal: Array<{ recordingId: string; ownerId: string; index: number; text: string; recordedAt: number }> = []
    const acknowledgeSpeechJournal = vi.fn(async () => ({ ok: true }))
    Object.assign(api, { acknowledgeSpeechJournal, pendingSpeechJournal: vi.fn(async () => journal) })
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const saves = holdTranscriptSaves(hookDeps)
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })
    const { recordingId } = (api.startSpeechRecognition.mock.calls[0] as unknown[])[0] as { recordingId: string }
    await act(async () => { listeners.result?.({ text: 'In flight.', isFinal: true, recordingId, segmentIndex: 0 } as never) })
    journal = [{ recordingId, ownerId: 'transcript-1', index: 0, text: 'In flight.', recordedAt: 1 }]
    await act(async () => { listeners.error?.({ message: 'Recording stopped: audio engine failed.', fatal: true }) })
    expect(result.current.liveTranscriptId).toBe('')

    await act(async () => {
      window.dispatchEvent(new Event('poutineAppForeground'))
      await vi.waitFor(() => expect(hookDeps.saveTranscriptDraftById).toHaveBeenCalledTimes(1))
    })
    await act(async () => { saves.persist() })
    expect(acknowledgeSpeechJournal).toHaveBeenCalledWith(recordingId, 0)
  })

  it('recovers journaled finals into a transcript that is not loaded, reading it from the vault', async () => {
    const onDisk = { id: 'transcript-on-disk', transcript: 'Saved before the kill.', speechSegments: { 'rec-9': 0 }, taskSuggestions: [] } as unknown as TranscriptRecord
    const journal = [
      { recordingId: 'rec-9', ownerId: 'transcript-on-disk', index: 0, text: 'Saved before the kill.', recordedAt: 1 },
      { recordingId: 'rec-9', ownerId: 'transcript-on-disk', index: 1, text: 'Never saved.', recordedAt: 2 },
    ]
    initPlatformApi({ pendingSpeechJournal: vi.fn(async () => journal), acknowledgeSpeechJournal: vi.fn(async () => ({ ok: true })) } as unknown as PlatformApi)
    const hookDeps = deps({
      transcriptById: new Map(),
      loadTranscript: vi.fn(async (id: string) => (id === onDisk.id ? onDisk : null)) as UseTranscriptionDeps['loadTranscript'],
    })
    vi.mocked(hookDeps.saveTranscriptDraft).mockImplementation((_record, _overrides, callbacks) => {
      callbacks?.onPersisted?.()
      return true
    })
    renderHook(() => useTranscription(hookDeps))
    await act(async () => { await vi.waitFor(() => expect(hookDeps.saveTranscriptDraft).toHaveBeenCalledTimes(1)) })

    expect(hookDeps.loadTranscript).toHaveBeenCalledWith('transcript-on-disk')
    expect(hookDeps.saveTranscriptDraft).toHaveBeenCalledWith(onDisk, {
      transcript: 'Saved before the kill.\n\nNever saved.',
      speechSegments: { 'rec-9': 1 },
    }, expect.objectContaining({ previous: onDisk }))
    expect(hookDeps.saveTranscriptDraftById).not.toHaveBeenCalled()
  })

  it('shows a paused notice during an interruption and resumes without stopping', async () => {
    const { listeners } = installNativeApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    await act(async () => { listeners.state?.({ state: 'paused', message: 'Paused while another app uses the microphone (call, Siri or alarm).' }) })
    expect(result.current.liveTranscriptId).toBe('transcript-1')
    expect(result.current.liveTranscriptStateByTranscriptId['transcript-1']?.notice).toEqual({ kind: 'paused', message: 'Paused while another app uses the microphone (call, Siri or alarm).' })

    await act(async () => { listeners.state?.({ state: 'recording' }) })
    expect(result.current.liveTranscriptId).toBe('transcript-1')
    expect(result.current.liveTranscriptStateByTranscriptId['transcript-1']?.notice).toEqual({ kind: 'listening', message: 'Recording' })
  })

  it('finishes a dictation with what was recorded when native capture stops on its own', async () => {
    const { api, listeners } = installNativeApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startRecording() })
    expect(result.current.recording).toBe(true)

    await act(async () => {
      listeners.error?.({ message: 'Recording stopped: another app took over the microphone and did not give it back.', fatal: true })
    })

    expect(api.stopAudioTranscriptionRecording).toHaveBeenCalled()
    expect(result.current.recording).toBe(false)
    expect(hookDeps.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'Speech recognition', message: 'Recording stopped: another app took over the microphone and did not give it back.' }), { supersedes: 'transcription' })
  })

  it('offers Allow download when a kept recording needs the system speech model', async () => {
    const message = speechSystemDownloadMessage('phone', true)
    initPlatformApi({
      startAudioTranscriptionRecording: vi.fn(async () => ({ ok: true as const })),
      stopAudioTranscriptionRecording: vi.fn(async () => { throw Object.assign(new Error(message), { code: 'asset-missing' }) }),
      onSpeechAudioLevel: vi.fn(() => () => undefined),
      onSpeechRecognitionResult: vi.fn(() => () => undefined),
      onSpeechRecognitionError: vi.fn(() => () => undefined),
    } as unknown as PlatformApi)
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startRecording() })
    await act(async () => { result.current.stopRecording() })
    await act(async () => { await Promise.resolve() })
    expect(hookDeps.showAppError).not.toHaveBeenCalled()
    const notices = renderHook(() => useAppNotices())
    const notice = notices.result.current.find((item) => item.key === 'speech-model-download')
    expect(notice).toMatchObject({
      title: 'Speech model not installed',
      message,
      action: { kind: 'allow-speech-model-download', label: 'Allow download' },
    })
    expect(notice?.title).not.toBe('Error')
    expect(notice?.message).not.toContain('On-device models')
    resetAppNoticesForTest()
  })

  it('replaces its own earlier speech-recognition error in the tray instead of stacking it (X6)', async () => {
    const { listeners } = installNativeApi()
    const hookDeps = deps({ transcriptBackend: 'apple-speech', showAppError })
    const { result } = renderHook(() => ({ transcription: useTranscription(hookDeps), notices: useAppNotices() }))
    for (const message of ['Recording stopped: the microphone went away.', 'Recording stopped: another app took over the microphone and did not give it back.']) {
      await act(async () => { await result.current.transcription.startRecording() })
      await act(async () => { listeners.error?.({ message, fatal: true }) })
    }
    expect(result.current.notices.map((notice) => notice.message)).toEqual(['Speech recognition\nRecording stopped: another app took over the microphone and did not give it back.'])
  })
})

describe('useTranscription streaming dictation (E2, desktop helper)', () => {
  it('keeps every final of a streamed dictation, plus the trailing ghost text, when it stops', async () => {
    const listeners: { result?: (data: { text: string; isFinal: boolean }) => void } = {}
    const api = {
      startSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      stopSpeechRecognition: vi.fn(async () => {
        listeners.result?.({ text: 'Third.', isFinal: true })
        return { ok: true as const }
      }),
      onSpeechRecognitionResult: vi.fn((callback: NonNullable<typeof listeners.result>) => {
        listeners.result = callback
        return () => { listeners.result = undefined }
      }),
    }
    initPlatformApi(api as unknown as PlatformApi)
    const apply = vi.fn()
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))
    await act(async () => { await result.current.startRecording({ id: 'field-1', apply }) })

    await act(async () => {
      listeners.result?.({ text: 'First sentence.', isFinal: true })
      listeners.result?.({ text: 'Second', isFinal: false })
      listeners.result?.({ text: 'Second one.', isFinal: true })
    })
    await act(async () => { result.current.stopRecording() })
    await act(async () => { await Promise.resolve() })

    expect(apply).toHaveBeenCalledWith('First sentence. Second one. Third.', undefined, undefined)
  })
})

describe('useTranscription permission errors (E2)', () => {
  it('reports a denied microphone as the permission notice with Open Settings, not a tray error (Z13)', async () => {
    const denied = Object.assign(new Error('Microphone access is off for Poutine. Turn on Microphone for Poutine in Settings to record.'), { code: 'permission-microphone' })
    initPlatformApi({
      startSpeechRecognition: vi.fn(async () => { throw denied }),
      stopSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      onSpeechRecognitionResult: vi.fn(() => () => undefined),
    } as unknown as PlatformApi)
    const hookDeps = deps({ transcriptBackend: 'apple-speech' })
    const { result } = renderHook(() => useTranscription(hookDeps))

    await act(async () => { await result.current.startLiveTranscript(transcriptRecord) })

    expect(result.current.liveTranscriptId).toBe('')
    expect(hookDeps.showAppError).not.toHaveBeenCalled()
    const notices = renderHook(() => useAppNotices())
    expect(notices.result.current.find((notice) => notice.key === 'permission:microphone')).toMatchObject({
      noticeClass: 'permission',
      title: 'Microphone access is off',
      action: { kind: 'open-permission-settings', permission: 'microphone', label: 'Open Settings' },
    })
    resetAppNoticesForTest()
  })
})

describe('useTranscription microphone level (V-H5)', () => {
  it('does not re-render the host (AppShell) for microphone level ticks while recording', async () => {
    let emitLevel: ((data: { level: number }) => void) | undefined
    initPlatformApi({
      startAudioTranscriptionRecording: vi.fn(async () => ({ ok: true as const })),
      stopAudioTranscriptionRecording: vi.fn(async () => ({ text: '', accepted: false })),
      onSpeechAudioLevel: vi.fn((callback: (data: { level: number }) => void) => {
        emitLevel = callback
        return () => undefined
      }),
    } as unknown as PlatformApi)
    let renders = 0
    const hookDeps = deps()
    const { result } = renderHook(() => {
      renders += 1
      return useTranscription(hookDeps)
    })
    await act(async () => { await result.current.startRecording() })
    expect(emitLevel).toBeDefined()
    const rendersBeforeLevels = renders
    await act(async () => {
      for (let tick = 0; tick < 30; tick += 1) emitLevel?.({ level: tick % 2 === 0 ? 0.1 : 0.9 })
    })
    expect(renders).toBe(rendersBeforeLevels)
  })
})

describe('useTranscription task extraction keeps saved suggestions', () => {
  function installStreaming() {
    const listeners: { result?: (data: { text: string; isFinal: boolean }) => void } = {}
    initPlatformApi({
      startSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      stopSpeechRecognition: vi.fn(async () => ({ ok: true as const })),
      onSpeechRecognitionResult: vi.fn((callback: NonNullable<typeof listeners.result>) => {
        listeners.result = callback
        return () => { listeners.result = undefined }
      }),
    } as unknown as PlatformApi)
    return listeners
  }

  const saved = { title: 'Order compost', assignees: [], urgent: false }
  const dismissed = { title: 'Call the nursery', assignees: [], urgent: false, status: 'dismissed' as const }

  function harness(extractor: UseTranscriptionDeps['callOfficialTaskExtractor']) {
    const listeners = installStreaming()
    const record = { id: 'transcript-1', transcript: 'Earlier words.', date: '2026-10-18', taskSuggestions: [saved, dismissed] } as unknown as TranscriptRecord
    const drafts: Record<string, Record<string, unknown>> = {}
    const hookDeps = deps({
      transcriptBackend: 'apple-speech',
      transcriptById: new Map([[record.id, record]]),
      draftFieldRef: <T,>(key: string, field: string, fallback: T) => (field in (drafts[key] ?? {}) ? at(drafts, key)[field] as T : fallback),
      patchDraft: vi.fn((key: string, field: string, value: unknown) => { drafts[key] = { ...drafts[key], [field]: value } }),
      callOfficialTaskExtractor: extractor,
    })
    const rendered = renderHook(() => useTranscription(hookDeps))
    return { listeners, hookDeps, drafts, record, ...rendered }
  }

  async function speakAndExtract(h: ReturnType<typeof harness>) {
    await act(async () => { await h.result.current.startLiveTranscript(h.record) })
    await act(async () => { h.listeners.result?.({ text: 'Riley will order compost and buy seeds.', isFinal: true }) })
    // The extraction ends when the extractor's promise settles; the hook applies it in the next turn.
    const extractor = vi.mocked(h.hookDeps.callOfficialTaskExtractor)
    await act(async () => {
      await vi.waitFor(() => expect(extractor).toHaveBeenCalled())
      await Promise.allSettled(extractor.mock.results.map((call) => call.value))
      await new Promise((resolve) => setImmediate(resolve))
    })
  }

  const suggestionSaves = (h: ReturnType<typeof harness>) => vi.mocked(h.hookDeps.saveTranscriptDraftById).mock.calls.filter((call) => call[1]?.taskSuggestions)

  it('reports a failed extraction in the status only, never in the suggestions', async () => {
    const h = harness(vi.fn(async () => { throw new Error('model offline') }))
    await speakAndExtract(h)

    expect(h.result.current.liveTaskExtractionByTranscriptId['transcript-1']?.notice).toEqual({ kind: 'error', message: 'Task extraction failed: model offline' })
    expect(h.drafts['transcript-1']?.suggestion).toBeUndefined()
    expect(suggestionSaves(h)).toEqual([])
  })

  it('leaves a reopened transcript\'s saved suggestions alone on an empty or invalid result', async () => {
    const empty = harness(vi.fn(async () => ({ response: { content: '[]' }, result: { actual: [], validationStatus: 'valid' } as never })))
    await speakAndExtract(empty)
    expect(empty.drafts['transcript-1']?.suggestion).toBeUndefined()
    expect(suggestionSaves(empty)).toEqual([])

    const invalid = harness(vi.fn(async () => ({ response: { content: 'not yaml: [' }, result: { actual: [], parseError: 'bad YAML', validationStatus: 'invalid' } as never })))
    await speakAndExtract(invalid)
    expect(invalid.drafts['transcript-1']?.suggestion).toBeUndefined()
    expect(suggestionSaves(invalid)).toEqual([])
  })

  it('adds only new suggestions: saved, dismissed and created ones never come back twice', async () => {
    const h = harness(vi.fn(async () => ({
      response: { content: '' },
      result: { actual: [{ ...saved }, { title: 'call the Nursery.', assignees: [], urgent: false }, { title: 'Buy seeds', assignees: [], urgent: false }], validationStatus: 'valid' } as never,
    })))
    await speakAndExtract(h)

    expect(suggestionSaves(h)).toEqual([['transcript-1', { taskSuggestions: [saved, dismissed, { title: 'Buy seeds', assignees: [], urgent: false }] }]])
  })
})
