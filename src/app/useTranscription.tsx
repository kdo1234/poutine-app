import type { PlatformApi } from '../platform/platformApiTypes'
import { errorMessageOr, followAbort, withTimeout } from '../domain/errors'
import { randomIdText } from '../domain/ids'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { FieldDictationControl } from '../components/FieldDictationControl'
import { ComposerDictationReadout } from '../components/DictationReadouts'
import { acceptedTranscript, isNoSpeechTranscriptResult } from './appHelpers'
import { currentTimestampMs, localDateKey } from './uiText'
import { appErrorEntry, type ShowAppError, appErrorCodeEntry, appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import {
  appendLiveSegment,
  appendTranscriptValue,
  focusTextControlAt,
  replaceUntranscribedAudioMarker,
  transcriptTextWithoutMarkers,
  untranscribedAudioMarker,
  insertedTranscriptCursorPosition,
  separatorForLiveTranscriptAppend,
  type TextSelectionRange,
} from '../domain/transcriptText'
import { formatTaskSuggestions, mergeExtractedTaskSuggestions, parseTaskSuggestionDraft } from '../eval/taskSuggestionParsing'
import { liveSuggestionDelayMs, liveTranscriptSliceMs, liveTranscriptStopDrainMs } from './runtimeConfig'
import type { normalizeEvalExtractionResult } from '../eval/taskEvalExtraction'
import type { ModelInvocationSource } from '../services/modelInvocationTracking'
import type { TranscriptBackend, TranscriptLanguage, TranscriptRecord, WorkspaceObject } from '../domain/types'
import type { BackgroundJob, LiveTaskExtractionNotice, LiveTranscriptNotice, ObjectEditorState, WorkspacePanel } from './types'
import { transcriptionJobStarter } from './transcriptionJob'
import { speechModelDownloadNotice, type AppErrorCode } from '../domain/appNotices'
import { parseSpeechAvailabilityReasonCode, speechAvailabilityReasonCopy, speechAvailabilityReasonIsModel, speechDownloadSurfaceFor, speechSystemDownloadMessage } from '../domain/speechModelDownload'
import { transcriptFailureText } from '../domain/transcriptQuality'
import { nativePluginErrorCode } from '../platform/nativePluginErrors'
import { getDeviceClass } from './deviceClass'
import { platformApi, platformMethod } from '../platform/platformApi'
import { usableTranscriptBackend } from './transcriptBackendAvailability'
import { platformCapabilities } from './platformPolicy'
import { logUiPromiseFailure, publishAppNotice, reportPermissionDenial, resolvePermissionDenied } from './appNoticeStore'
import { openMicrophoneStream } from '../platform/permissionRequests'
import { transcriptionStopMessageForFlushReason } from './transcriptionFlushPolicy'
import { RecordingStartGate, acquireMicrophoneStream, setUpWithStream } from './recordingStartGate'
import { acquirePowerDimSuppression, releasePowerDimSuppression } from '../platform/powerDim'
import { publishMicrophoneLevel, resetMicrophoneLevel } from './microphoneLevelStore'
import { LiveStreamingTranscriptSession, LiveTaskSuggestionScheduler, LiveTranscriptChunkController, LiveTranscriptSegmentMeter, type LiveStreamingJournalKey } from './liveTranscriptController'
import { speechSegmentsWith } from './speechJournalRecovery'
import { logRuntimeError } from '../services/logger'
import { useSpeechJournalRecovery } from './useSpeechJournalRecovery'
import {
  composerDictationStateFor,
  composerDictationTargetId,
  preferredRecordedAudioMimeType,
  shouldRenderFieldDictationButton,
  transitionDictationPhase,
  type ComposerDictation,
  type DictationPhase,
  type DictationPhaseEvent,
  type ComposerDictationStateByTargetId,
  type LiveTaskExtractionStateByTranscriptId,
  type LiveTranscriptStateByTranscriptId,
} from './transcriptionState'
import { clamp } from '../domain/clamp'
import { nowMs } from '../domain/dateKeys'

type TaskExtractorResult = ReturnType<typeof normalizeEvalExtractionResult>
type AudioTranscriptResult = Awaited<ReturnType<NonNullable<PlatformApi['transcribeAudio']>>>
type NativeSpeechSession =
  | {
    kind: 'oneshot'
    target: null | {
      id: string
      apply?: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void
      control?: HTMLInputElement | HTMLTextAreaElement | null
      selection?: TextSelectionRange | null
      /** iOS: a transcript that owns this recording; a failed clip is kept for its "Retry transcription" under a fresh retry id. */
      retryOwnerId?: string
    }
  }
  | { kind: 'live'; transcriptId: string }
type NativeOneShotTarget = Extract<NativeSpeechSession, { kind: 'oneshot' }>['target']
type LiveAppendOptions = {
  onSaved?: (persisted: boolean) => void
  journal?: LiveStreamingJournalKey
  loaded?: TranscriptRecord
  /** A failed chunk's placeholder: written as it is, with no notice. */
  placeholder?: boolean
}

function speechModelDownloadText(recordingKept: boolean) {
  return speechSystemDownloadMessage(speechDownloadSurfaceFor(getDeviceClass()), recordingKept)
}

type SpeechStartBlock = { kind: 'model' | 'other'; message: string }

async function speechStartBlock(api: ReturnType<typeof platformApi>, language?: string): Promise<SpeechStartBlock | null> {
  if (typeof api?.speechEngineAvailability !== 'function') return null
  const availability = await api.speechEngineAvailability({ language })
  if (!availability || availability.state === 'ready') return null
  const reasonCode = parseSpeechAvailabilityReasonCode(availability.reasonCode)
  return {
    kind: speechAvailabilityReasonIsModel(reasonCode) ? 'model' : 'other',
    message: speechAvailabilityReasonCopy(reasonCode, speechDownloadSurfaceFor(getDeviceClass())),
  }
}

async function settledWithin(promises: Promise<unknown>[], timeoutMs: number) {
  if (promises.length === 0) return
  // These stop promises have no signal. The time limit only stops waiting; a chunk that is
  // already writing still finishes.
  const settled = Promise.allSettled(promises)
  const signal = withTimeout(undefined, timeoutMs)
  await new Promise<void>((resolve) => {
    const followed = followAbort(signal, () => resolve())
    void (async () => {
      try {
        await settled
      } catch {
        // best-effort: the next recording step runs after this one settles
      }
      followed.stop()
      resolve()
    })()
  })
}

function createRecordedAudioRecorder(stream: MediaStream) {
  const preferredMimeType = preferredRecordedAudioMimeType()
  return new MediaRecorder(stream, preferredMimeType ? { mimeType: preferredMimeType } : undefined)
}

export type UseTranscriptionDeps = {
  workspaceReady: boolean
  /** The vault this window writes to: live text is only ever appended into the vault it was recorded in. */
  vaultPath: string
  fieldDictationButtonsEnabled?: boolean
  transcriptBackend: TranscriptBackend
  transcriptLanguage: TranscriptLanguage
  transcriptOnDeviceOnly: boolean
  transcriptById: Map<string, TranscriptRecord>
  workspacePanelsRef: RefObject<WorkspacePanel[]>
  focusedWorkspacePanelId: string
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  showAppError: ShowAppError
  /** The Jobs list: long transcription runs (Retry transcription) publish there (R25). */
  publishJobs: (update: (jobs: BackgroundJob[]) => BackgroundJob[]) => void
  draftFieldRef: <T>(objectKey: string, field: string, fallback: T) => T
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  saveTranscriptDraft: (
    record: TranscriptRecord,
    overrides?: Partial<Pick<TranscriptRecord, 'transcript' | 'taskSuggestions' | 'speechSegments'>>,
    /** `previous`: the transcript as just read from the vault (recovery of one this window has not loaded). */
    callbacks?: { onPersisted?: () => void; onFailed?: () => void; previous?: TranscriptRecord },
  ) => unknown
  /** Reads a transcript from the vault (iOS journal recovery of one that is not loaded). */
  loadTranscript: (id: string) => Promise<WorkspaceObject | null>
  /** Resolves false when nothing was saved; `callbacks` report the write (E2 speech journal). */
  saveTranscriptDraftById: (
    id: string,
    overrides?: Partial<Pick<TranscriptRecord, 'transcript' | 'taskSuggestions' | 'speechSegments'>>,
    callbacks?: { onPersisted?: () => void; onFailed?: () => void },
  ) => boolean | void | Promise<boolean | void>
  transcriptEditorState: (record: TranscriptRecord) => ObjectEditorState
  callOfficialTaskExtractor: (
    source: ModelInvocationSource,
    messageId: string,
    input: string,
    currentDate: string,
    abortSignal?: AbortSignal,
  ) => Promise<{ response: { content: string }; result: TaskExtractorResult }>
  showServerConnectionError: (error: unknown) => void
}

export function useTranscription(deps: UseTranscriptionDeps) {
  const {
    workspaceReady,
    vaultPath,
    fieldDictationButtonsEnabled = true,
    transcriptBackend,
    transcriptLanguage,
    transcriptOnDeviceOnly,
    transcriptById,
    workspacePanelsRef,
    focusedWorkspacePanelId,
    activeRightWorkspaceTabIds,
    activeWorkspaceTabId,
    showAppError,
    publishJobs,
    draftFieldRef,
    patchDraft,
    saveTranscriptDraft,
    saveTranscriptDraftById,
    loadTranscript,
    transcriptEditorState,
    callOfficialTaskExtractor,
    showServerConnectionError,
  } = deps
  // Z13: a denied permission is the permission owner's notice (with Open Settings); any other start failure stays in the tray.
  const showSpeechModelDownload = (message: string) => {
    publishAppNotice(speechModelDownloadNotice(message))
  }

  const showStartError = (path: string, error: unknown, fallback: AppErrorCode) => {
    if (nativePluginErrorCode('PoutineSpeech', error) === 'asset-missing') {
      showSpeechModelDownload(errorMessageOr(error, speechModelDownloadText(false)))
      return
    }
    if (!reportPermissionDenial(error)) showAppError(appErrorEntry(path, error, fallback), { supersedes: 'transcription' })
  }

  const [dictationPhase, setDictationPhase] = useState<DictationPhase>('idle')
  const recording = dictationPhase === 'recording'
  const transcribing = dictationPhase === 'transcribing'
  function setDictationEvent(event: DictationPhaseEvent) {
    setDictationPhase((phase) => transitionDictationPhase(phase, event))
  }
  const [composerDictationByTargetId, setComposerDictationByTargetId] = useState<ComposerDictationStateByTargetId>({})
  const [liveTranscriptId, setLiveTranscriptId] = useState('')
  const [recordingStartedTranscriptIds, setRecordingStartedTranscriptIds] = useState<Set<string>>(new Set())
  const [liveTranscriptStateByTranscriptId, setLiveTranscriptStateByTranscriptId] = useState<LiveTranscriptStateByTranscriptId>({})
  const [liveTaskExtractionByTranscriptId, setLiveTaskExtractionByTranscriptId] = useState<LiveTaskExtractionStateByTranscriptId>({})
  const [activeTranscriptTarget, setActiveTranscriptTarget] = useState<string | null>(null)

  const transcriptBackendRef = useRef(transcriptBackend)
  const transcriptLanguageRef = useRef(transcriptLanguage)
  const transcriptOnDeviceOnlyRef = useRef(transcriptOnDeviceOnly)
  const vaultPathRef = useRef(vaultPath)
  // Desktop chunk recorders asked to stop whose final chunk is not queued yet.
  const liveSegmentStopsRef = useRef(new Set<Promise<void>>())
  const liveSegmentQueuedRef = useRef(new WeakMap<MediaRecorder, Promise<void>>())
  const recorderRef = useRef<MediaRecorder | null>(null)
  const discardRecordingRef = useRef(false)
  const audioChunksRef = useRef<Blob[]>([])
  const audioStreamRef = useRef<MediaStream | null>(null)
  const transcriptTargetRef = useRef<null | {
    id: string
    apply?: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void
    control?: HTMLInputElement | HTMLTextAreaElement | null
    selection?: TextSelectionRange | null
  }>(null)
  const dictationPendingTargetRef = useRef<null | {
    control: HTMLInputElement | HTMLTextAreaElement | null
    selection: TextSelectionRange | null
  }>(null)
  const liveRecorderRef = useRef<MediaRecorder | null>(null)
  const liveStreamRef = useRef<MediaStream | null>(null)
  const liveSegmentTimerRef = useRef<number | null>(null)
  const liveTranscriptActiveRef = useRef(false)
  const liveSegmentPeakRef = useRef(0)
  const liveTranscriptLastWordAtRef = useRef<Record<string, number>>({})
  const liveChunkControllerRef = useRef<LiveTranscriptChunkController<AudioTranscriptResult> | null>(null)
  const appendLiveTranscriptResultRef = useRef<(transcriptId: string, transcriptText: string, recognizedAt: number, options?: LiveAppendOptions) => void>(() => undefined)
  // E2 (iOS): the native journal entry of the live recording (see speechJournalRecovery.ts).
  const liveRecordingIdRef = useRef<string | null>(null)
  // Journaled finals whose transcript save has not settled, per recording.
  const journalSavesInFlightRef = useRef(new Map<string, number>())
  const liveTaskSuggestionSchedulerRef = useRef<LiveTaskSuggestionScheduler | null>(null)
  const liveTaskSuggestionRunnerRef = useRef<(transcriptId: string, transcript: string) => void>(() => undefined)
  const transcriptTaskExtractionRequestRef = useRef<Record<string, number>>({})
  const audioLevelContextRef = useRef<AudioContext | null>(null)
  const audioLevelSourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const audioLevelFrameRef = useRef<number | null>(null)
  const audioLevelValueRef = useRef(0)
  const audioLevelAvailableRef = useRef(false)
  const nativeSpeechSessionRef = useRef<NativeSpeechSession | null>(null)
  const liveStreamingSessionRef = useRef<LiveStreamingTranscriptSession | null>(null)
  const nativeSpeechTextRef = useRef('')
  const nativeSpeechGhostRef = useRef('')
  const nativeSpeechCleanupRef = useRef<Array<() => void>>([])
  const nativeAudioLevelCleanupRef = useRef<(() => void) | null>(null)
  const startGateRef = useRef(new RecordingStartGate())
  function cancelDictationStart(): boolean {
    if (startGateRef.current.pendingKind() !== 'dictation') return false
    startGateRef.current.cancel('dictation')
    setDictationEvent('reset')
    return true
  }
  const visibleTranscriptionActivity = recording || transcribing || Boolean(liveTranscriptId) || Object.values(liveTranscriptStateByTranscriptId).some((state) => state.transcribing)

  transcriptBackendRef.current = transcriptBackend
  transcriptLanguageRef.current = transcriptLanguage
  transcriptOnDeviceOnlyRef.current = transcriptOnDeviceOnly
  vaultPathRef.current = vaultPath
  liveTaskSuggestionRunnerRef.current = (transcriptId, transcript) => {
    void suggestTasksForTranscript(transcriptId, transcript)
  }

  useEffect(() => {
    if (!visibleTranscriptionActivity) return undefined
    let released = false
    let token: string | null = null
    void (async () => {
      const pending = acquirePowerDimSuppression('recording', 'transcription')
      let nextToken: Awaited<typeof pending>
      try {
        nextToken = await pending
      } catch (error: unknown) {
        return logUiPromiseFailure(error)
      }
      if (released) {
        void releasePowerDimSuppression(nextToken)
      } else {
        token = nextToken
      }
    })()
    return () => {
      released = true
      void releasePowerDimSuppression(token)
    }
  }, [visibleTranscriptionActivity])

  const liveChunkController = useCallback(() => {
    if (!liveChunkControllerRef.current) {
      liveChunkControllerRef.current = new LiveTranscriptChunkController<AudioTranscriptResult>({
        transcribe: async (bytes, mimeType, { transcriptId, retryId }) => {
          const api = platformApi()
          if (!api?.transcribeAudio) throw new Error('Audio transcript is unavailable in this build.')
          const backend = await usableTranscriptBackend(transcriptBackendRef.current)
          return api.transcribeAudio(bytes, mimeType, {
            backend,
            language: transcriptLanguageRef.current,
            requireOnDevice: backend === 'apple-speech' && transcriptOnDeviceOnlyRef.current,
            // E2: a failed chunk's audio is kept (temp, ≤ 7 days) for this transcript's "Retry transcription".
            retryOwnerId: transcriptId,
            retryId,
          })
        },
        accepted: acceptedTranscript,
        resultText: (result) => result.text,
        resultReason: (result) => transcriptFailureText(result.reason),
        appendAccepted: (transcriptId, text, recognizedAt, chunkVaultPath) => {
          // A chunk that finished after its vault was switched away is never written into the next one.
          if (chunkVaultPath !== vaultPathRef.current) {
            showAppError(appErrorCodeEntry('live-transcript-vault-closed', 'Live transcript'), { supersedes: 'transcription' })
            return
          }
          appendLiveTranscriptResultRef.current(transcriptId, text, recognizedAt)
        },
        // Where a failed chunk's text belongs, the transcript holds a marker naming its kept
        // audio: "Retry transcription" puts the recovered text there (not at the end).
        appendFailed: async (chunk) => {
          if (chunk.vaultPath !== vaultPathRef.current) return
          await markKeptAudio(chunk.transcriptId, chunk.retryId)
        },
        now: currentTimestampMs,
        audioLevelAvailable: () => audioLevelAvailableRef.current,
        setTranscribing: setTranscriptLiveTranscribing,
        setNotice: setTranscriptLiveNotice,
        reportError: (error) => {
          showAppError(appErrorEntry('Live transcript', error, 'live-transcript-chunk-failed'), { supersedes: 'transcription' })
        },
      })
    }
    return liveChunkControllerRef.current
  }, [showAppError])

  function liveTaskSuggestionScheduler() {
    if (!liveTaskSuggestionSchedulerRef.current) {
      liveTaskSuggestionSchedulerRef.current = new LiveTaskSuggestionScheduler({
        delayMs: liveSuggestionDelayMs,
        run: (transcriptId, transcript) => liveTaskSuggestionRunnerRef.current(transcriptId, transcript),
      })
    }
    return liveTaskSuggestionSchedulerRef.current
  }

  function setTranscriptTaskExtractionState(transcriptId: string, pending: boolean, notice: LiveTaskExtractionNotice) {
    if (!transcriptId) return
    setLiveTaskExtractionByTranscriptId((current) => ({
      ...current,
      [transcriptId]: { pending, notice },
    }))
  }

  function setTranscriptLiveNotice(transcriptId: string, notice: LiveTranscriptNotice) {
    if (!transcriptId) return
    setLiveTranscriptStateByTranscriptId((current) => ({
      ...current,
      [transcriptId]: {
        ...current[transcriptId],
        transcribing: current[transcriptId]?.transcribing ?? false,
        notice,
      },
    }))
  }

  function setTranscriptGhostText(transcriptId: string, ghostText: string) {
    if (!transcriptId) return
    setLiveTranscriptStateByTranscriptId((current) => {
      if ((current[transcriptId]?.ghostText ?? '') === ghostText) return current
      return {
        ...current,
        [transcriptId]: {
          transcribing: current[transcriptId]?.transcribing ?? false,
          notice: current[transcriptId]?.notice ?? { kind: 'listening', message: 'Recording' },
          ghostText,
        },
      }
    })
  }

  function setTranscriptLiveTranscribing(transcriptId: string, transcribing: boolean) {
    if (!transcriptId) {
      setLiveTranscriptStateByTranscriptId((current) => Object.fromEntries(Object.entries(current).map(([id, state]) => [id, { ...state, transcribing: false }])))
      return
    }
    setLiveTranscriptStateByTranscriptId((current) => ({
      ...current,
      [transcriptId]: {
        transcribing,
        notice: current[transcriptId]?.notice ?? { kind: 'idle', message: 'Ready to record' },
      },
    }))
  }

  function clearTranscriptTaskExtractionState(transcriptId: string) {
    if (!transcriptId) return
    setLiveTaskExtractionByTranscriptId((current) => {
      if (!current[transcriptId]) return current
      const { [transcriptId]: removed, ...remaining } = current
      void removed
      return remaining
    })
  }

  function speechRecognitionOptions() {
    return {
      language: transcriptLanguage,
      requireOnDevice: selectedNativeSpeechBackend() && transcriptOnDeviceOnly,
    }
  }

  function cleanupNativeSpeechListeners() {
    nativeSpeechCleanupRef.current.forEach((cleanup) => cleanup())
    nativeSpeechCleanupRef.current = []
  }

  function stopNativeAudioLevelMonitor() {
    nativeAudioLevelCleanupRef.current?.()
    nativeAudioLevelCleanupRef.current = null
    audioLevelValueRef.current = 0
    audioLevelAvailableRef.current = false
    resetMicrophoneLevel()
  }

  function startNativeAudioLevelMonitor() {
    stopNativeAudioLevelMonitor()
    const api = platformApi()
    if (!api?.onSpeechAudioLevel) return
    audioLevelAvailableRef.current = true
    nativeAudioLevelCleanupRef.current = api.onSpeechAudioLevel((data) => {
      const rawLevel = Number.isFinite(data.level) ? data.level : 0
      const level = clamp(rawLevel, 0, 1)
      const smoothed = audioLevelValueRef.current * 0.5 + level * 0.5
      audioLevelValueRef.current = smoothed
      if (liveTranscriptActiveRef.current) liveSegmentPeakRef.current = Math.max(liveSegmentPeakRef.current, smoothed)
      publishMicrophoneLevel(smoothed)
    })
  }

  function installNativeSpeechListeners(
    onResult: (text: string, isFinal: boolean, confidence?: number, journal?: LiveStreamingJournalKey) => void,
    onError: (message: string, fatal: boolean, code?: string) => void,
    onRecordingState?: (state: string, message?: string) => void,
  ) {
    cleanupNativeSpeechListeners()
    const api = platformApi()
    const resultCleanup = api?.onSpeechRecognitionResult?.((data) => onResult(
      data.text,
      data.isFinal,
      data.confidence,
      typeof data.recordingId === 'string' && typeof data.segmentIndex === 'number' ? { recordingId: data.recordingId, segmentIndex: data.segmentIndex } : undefined,
    ))
    const errorCleanup = api?.onSpeechRecognitionError?.((data) => onError(data.message, data.fatal === true, data.code))
    const stateCleanup = onRecordingState ? api?.onSpeechRecordingState?.((data) => onRecordingState(data.state, data.message)) : undefined
    nativeSpeechCleanupRef.current = [resultCleanup, errorCleanup, stateCleanup].filter((cleanup): cleanup is () => void => Boolean(cleanup))
  }

  function applyTranscriptTextToTarget(text: string, target: NativeOneShotTarget | undefined) {
    if (!text) {
      clearSendWhenTranscribedForActiveTarget()
      return
    }
    if (target) {
      if (target.apply) {
        const liveSelection = selectionForFocusedControl(target.control) ?? target.selection
        const currentValue = target.control?.value
        const separator = target.control instanceof HTMLTextAreaElement ? '\n' : ' '
        const cursor = insertedTranscriptCursorPosition(currentValue ?? '', text, separator, liveSelection)
        target.apply(text, liveSelection, currentValue)
        focusTextControlAt(target.control, cursor)
      } else {
        appendComposerDictationText(target.id, text)
      }
      return
    }
    const fallbackTargetId = activeTranscriptTarget?.startsWith('composer:') ? activeTranscriptTarget : ''
    if (fallbackTargetId) appendComposerDictationText(fallbackTargetId, text)
  }

  function applyNativeOneShotTranscript() {
    const text = [nativeSpeechTextRef.current, nativeSpeechGhostRef.current].map((part) => part.trim()).filter(Boolean).join(' ')
    const session = nativeSpeechSessionRef.current
    if (!session || session.kind !== 'oneshot') return
    applyTranscriptTextToTarget(text, session.target)
  }

  function resetNativeOneShotState() {
    cleanupNativeSpeechListeners()
    stopNativeAudioLevelMonitor()
    nativeSpeechTextRef.current = ''
    nativeSpeechGhostRef.current = ''
    nativeSpeechSessionRef.current = null
    setActiveTranscriptTarget(null)
    setDictationEvent('reset')
  }

  /** Writes the untranscribed-audio marker for a failure whose audio was kept (desktop chunk or iOS recording). */
  async function markKeptAudio(transcriptId: string, retryId: string) {
    const kept = await platformMethod('failedTranscriptions')?.(transcriptId).catch((error: unknown) => { logRuntimeError('speech.failed_chunks_read_failed', error); return [] })
    if (!kept?.some((entry) => entry.retryId === retryId)) return
    appendLiveTranscriptResultRef.current(transcriptId, untranscribedAudioMarker(retryId), currentTimestampMs(), { placeholder: true })
  }

  function canUseNativeSpeech() {
    const api = platformApi()
    return Boolean(
      (typeof api?.startAudioTranscriptionRecording === 'function' && typeof api.stopAudioTranscriptionRecording === 'function')
      || (
        typeof api?.startSpeechRecognition === 'function'
        && typeof api.stopSpeechRecognition === 'function'
        && typeof api.onSpeechRecognitionResult === 'function'
      ),
    )
  }

  function canUseNativeRecordedTranscription() {
    const api = platformApi()
    return Boolean(typeof api?.startAudioTranscriptionRecording === 'function' && typeof api.stopAudioTranscriptionRecording === 'function')
  }

  function canUseNativeStreamingLiveTranscription() {
    const api = platformApi()
    return Boolean(
      typeof api?.startSpeechRecognition === 'function'
      && typeof api.stopSpeechRecognition === 'function'
      && typeof api.onSpeechRecognitionResult === 'function',
    )
  }

  function selectedNativeSpeechBackend() {
    return transcriptBackend === 'apple-speech'
  }

  function reportNativeSpeechUnavailable() {
    showAppError(appErrorCodeEntry('apple-speech-unavailable', 'Speech recognition'), { supersedes: 'transcription' })
  }

  async function startNativeRecording(target: NativeOneShotTarget | undefined, token: number) {
    const api = platformApi()
    if (!canUseNativeSpeech()) {
      showAppError(appErrorCodeEntry('audio-transcript-unavailable', 'Audio'), { supersedes: 'transcription' })
      return
    }
    try {
      nativeSpeechTextRef.current = ''
      nativeSpeechSessionRef.current = { kind: 'oneshot', target: target ?? null }
      transcriptTargetRef.current = target ?? null
      setActiveTranscriptTarget(target?.id ?? null)
      if (api?.startAudioTranscriptionRecording && api.stopAudioTranscriptionRecording) {
        startNativeAudioLevelMonitor()
        // Native capture can end on its own (an interruption that never
        // resumes, low storage): transcribe what was recorded and say why.
        installNativeSpeechListeners(
          () => undefined,
          (message, fatal, code) => {
            if (!fatal) return
            if (code === 'asset-missing') showSpeechModelDownload(message)
            else showAppError(appErrorDetailEntry('Speech recognition', message), { supersedes: 'transcription' })
            void stopNativeRecording()
          },
        )
        await api.startAudioTranscriptionRecording(speechRecognitionOptions())
        if (!startGateRef.current.isCurrent(token)) {
          // Torn down while the native start (permission prompt) was pending.
          // best-effort: stopping a capture that was torn down during the permission prompt
          void api.stopAudioTranscriptionRecording(speechRecognitionOptions())?.catch(() => undefined)
          resetNativeOneShotState()
          return
        }
      } else if (api?.startSpeechRecognition) {
        const blocked = await speechStartBlock(api, transcriptLanguage)
        if (blocked) {
          resetNativeOneShotState()
          if (blocked.kind === 'model') showSpeechModelDownload(blocked.message)
          else {
            const text = blocked.message
            showAppError(appErrorDetailEntry('Speech recognition', text), { supersedes: 'transcription' })
          }
          return
        }
        startNativeAudioLevelMonitor()
        // Streaming dictation (Mac speech helper): each final is one
        // utterance, so finals accumulate; the volatile result is the
        // trailing ghost text, kept if the dictation stops before its final.
        nativeSpeechGhostRef.current = ''
        installNativeSpeechListeners(
          (text, isFinal) => {
            const trimmed = text.trim()
            if (isFinal) {
              nativeSpeechTextRef.current = [nativeSpeechTextRef.current, trimmed].filter(Boolean).join(' ')
              nativeSpeechGhostRef.current = ''
            } else {
              nativeSpeechGhostRef.current = trimmed
            }
          },
          (message) => {
            showAppError(appErrorDetailEntry('Speech recognition', message), { supersedes: 'transcription' })
            resetNativeOneShotState()
          },
        )
        await api.startSpeechRecognition(speechRecognitionOptions())
        if (!startGateRef.current.isCurrent(token)) {
          // best-effort: stopping recognition that was torn down during the permission prompt
          void api.stopSpeechRecognition?.()?.catch(() => undefined)
          resetNativeOneShotState()
          return
        }
      } else {
        throw new Error('Audio transcript is unavailable in this build.')
      }
      resolvePermissionDenied('microphone', 'speech')
      setDictationEvent('started')
    } catch (error) {
      resetNativeOneShotState()
      showStartError('Speech recognition', error, 'speech-recognition-start-failed')
    }
  }

  async function stopNativeRecording(options: { discard?: boolean } = {}) {
    const api = platformApi()
    if (!nativeSpeechSessionRef.current || nativeSpeechSessionRef.current.kind !== 'oneshot') return
    startGateRef.current.cancel('dictation')
    setDictationEvent('stop')
    const retryOwnerId = nativeSpeechSessionRef.current.target?.retryOwnerId
    const retryId = retryOwnerId && !options.discard ? `poutine-speech-${crypto.randomUUID()}` : ''
    try {
      if (canUseNativeRecordedTranscription()) {
        const result = await api?.stopAudioTranscriptionRecording?.({ ...speechRecognitionOptions(), ...(retryId && retryOwnerId ? { retryId, retryOwnerId } : {}) })
        if (result && !acceptedTranscript(result)) {
          if (!options.discard && !isNoSpeechTranscriptResult(result)) {
            showAppError(appErrorCodeEntry('low-confidence-transcript', 'Speech recognition', { detail: transcriptFailureText(result.reason) }), { supersedes: 'transcription' })
          }
          return
        }
        nativeSpeechTextRef.current = result?.text ?? ''
      } else {
        await api?.stopSpeechRecognition?.()
      }
      if (!options.discard) applyNativeOneShotTranscript()
    } catch (error) {
      if (retryId && retryOwnerId) await markKeptAudio(retryOwnerId, retryId)
      if (!options.discard) {
        if (nativePluginErrorCode('PoutineSpeech', error) === 'asset-missing') showSpeechModelDownload(errorMessageOr(error, speechModelDownloadText(true)))
        else showAppError(appErrorEntry('Speech recognition', error, 'speech-recognition-stop-failed'), { supersedes: 'transcription' })
      }
    } finally {
      resetNativeOneShotState()
    }
  }

  async function stopNativeLiveTranscript(message = 'Recording stopped.') {
    const api = platformApi()
    liveTranscriptActiveRef.current = false
    const session = nativeSpeechSessionRef.current
    const stoppedTranscriptId = session?.kind === 'live' ? session.transcriptId : ''
    const stoppedRecordingId = liveRecordingIdRef.current
    liveRecordingIdRef.current = null
    try {
      // Native live transcripts always stream (startNativeStreamingLiveTranscript).
      await api?.stopSpeechRecognition?.()
      liveStreamingSessionRef.current?.flushPending()
    } catch (error) {
      showAppError(appErrorEntry('Live transcript', error, 'live-transcript-stop-failed'), { supersedes: 'transcription' })
    }
    // A recording that failed kept its audio (iOS): the transcript names it so "Retry transcription" can place the text.
    if (stoppedTranscriptId && stoppedRecordingId) await markKeptAudio(stoppedTranscriptId, stoppedRecordingId)
    cleanupNativeSpeechListeners()
    stopNativeAudioLevelMonitor()
    liveStreamingSessionRef.current = null
    nativeSpeechSessionRef.current = null
    scheduleTaskSuggestionFromCurrentTranscript(stoppedTranscriptId)
    setLiveTranscriptId('')
    setTranscriptGhostText(stoppedTranscriptId, '')
    setTranscriptLiveTranscribing(stoppedTranscriptId, false)
    setTranscriptLiveNotice(stoppedTranscriptId, { kind: 'idle', message })
  }

  // Streaming-first live capture: partial hypotheses give live feedback, only
  // finalized recognition segments are committed into the transcript. Unlike
  // the chunked fallback there is no audio-file rotation, so words are never
  // mangled at chunk boundaries and the recognizer keeps its full context.
  async function startNativeStreamingLiveTranscript(record: TranscriptRecord, token: number) {
    const api = platformApi()
    if (!canUseNativeStreamingLiveTranscription()) {
      showAppError(appErrorCodeEntry('audio-transcript-unavailable', 'Audio'), { supersedes: 'transcription' })
      return
    }
    const blocked = await speechStartBlock(api, transcriptLanguage)
    if (blocked) {
      if (blocked.kind === 'model') showSpeechModelDownload(blocked.message)
      else {
        const text = blocked.message
        showAppError(appErrorDetailEntry('Live transcript', text), { supersedes: 'transcription' })
      }
      return
    }
    try {
      nativeSpeechTextRef.current = ''
      nativeSpeechSessionRef.current = { kind: 'live', transcriptId: record.id }
      const recordingId = `rec_${nowMs().toString(36)}_${randomIdText(6)}`
      liveRecordingIdRef.current = recordingId
      liveTranscriptActiveRef.current = true
      liveSegmentPeakRef.current = 0
      delete liveTranscriptLastWordAtRef.current[record.id]
      liveStreamingSessionRef.current = new LiveStreamingTranscriptSession(record.id, {
        commit: (transcriptId, text, recognizedAt, journal) => appendLiveTranscriptResultRef.current(transcriptId, text, recognizedAt, journal ? {
          journal,
          onSaved: (persisted) => { if (persisted) acknowledgeSpeechJournal(journal) },
        } : {}),
        acknowledge: (journal) => acknowledgeSpeechJournal(journal),
        // The live partial is shown as ghost text after the transcript (E2).
        partial: (transcriptId, text) => setTranscriptGhostText(transcriptId, text),
        now: currentTimestampMs,
      })
      setTranscriptLiveNotice(record.id, { kind: 'listening', message: 'Recording' })
      clearTranscriptTaskExtractionState(record.id)
      setLiveTranscriptId(record.id)
      setRecordingStartedTranscriptIds((current) => new Set([...current, record.id]))
      startNativeAudioLevelMonitor()
      installNativeSpeechListeners(
        (text, isFinal, _confidence, journal) => liveStreamingSessionRef.current?.handleResult(text, isFinal, journal),
        (message, fatal, code) => {
          liveStreamingSessionRef.current?.handleError()
          if (!fatal) return
          // Native recognition gave up (the plugin already stopped its
          // session): end the live transcript instead of showing "Recording".
          if (code === 'asset-missing') showSpeechModelDownload(message)
          else showAppError(appErrorDetailEntry('Live transcript', message), { supersedes: 'transcription' })
          void stopNativeLiveTranscript(/^Recording stopped/u.test(message) ? message : `Recording stopped: ${message}`)
        },
        (state, message) => {
          // Interruptions (call, Siri, alarm) pause the native capture; the
          // session stays alive and resumes by itself (E2 background recording).
          if (state === 'paused') setTranscriptLiveNotice(record.id, { kind: 'paused', message: message ?? 'Paused.' })
          else if (state === 'recording') setTranscriptLiveNotice(record.id, { kind: 'listening', message: 'Recording' })
        },
      )
      // E2: the native plugin journals each final (text only) until it is saved here.
      // iOS also keeps this recording's audio in temp (as the retry id `recordingId`) if its transcription fails.
      await api?.startSpeechRecognition?.({ ...speechRecognitionOptions(), recordingId, ownerId: record.id, retryId: recordingId, retryOwnerId: record.id })
      if (!startGateRef.current.isCurrent(token)) {
        // Stopped while the native start (permission prompt) was pending: the
        // stop already reset JS state; release the late native capture.
        // best-effort: releasing a native capture that started after stop
        void api?.stopSpeechRecognition?.()?.catch(() => undefined)
        return
      }
      resolvePermissionDenied('microphone', 'speech')
      void saveTranscriptDraft(record)
    } catch (error) {
      liveTranscriptActiveRef.current = false
      liveStreamingSessionRef.current = null
      nativeSpeechSessionRef.current = null
      cleanupNativeSpeechListeners()
      stopNativeAudioLevelMonitor()
      setLiveTranscriptId('')
      setTranscriptLiveNotice(record.id, { kind: 'error', message: 'Unable to start recording.' })
      showStartError('Speech recognition', error, 'live-transcript-start-failed')
    }
  }

  function clearLiveSegmentTimer() {
    if (!liveSegmentTimerRef.current) return
    window.clearInterval(liveSegmentTimerRef.current)
    liveSegmentTimerRef.current = null
  }

  function finishLiveTranscriptStop(message = 'Recording stopped.') {
    scheduleTaskSuggestionFromCurrentTranscript(liveTranscriptId)
    liveStreamRef.current?.getTracks().forEach((track) => track.stop())
    liveStreamRef.current = null
    liveRecorderRef.current = null
    stopAudioLevelMonitor()
    setLiveTranscriptId('')
    setTranscriptLiveNotice(liveTranscriptId, { kind: 'idle', message })
  }

  function stopAudioLevelMonitor() {
    if (audioLevelFrameRef.current) {
      window.cancelAnimationFrame(audioLevelFrameRef.current)
      audioLevelFrameRef.current = null
    }
    audioLevelSourceRef.current?.disconnect()
    audioLevelSourceRef.current = null
    // best-effort: closing the audio meter when recording stops
    void audioLevelContextRef.current?.close().catch(() => undefined)
    audioLevelContextRef.current = null
    audioLevelValueRef.current = 0
    audioLevelAvailableRef.current = false
    resetMicrophoneLevel()
  }

  function startAudioLevelMonitor(stream: MediaStream) {
    stopAudioLevelMonitor()
    const AudioContextConstructor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextConstructor) return

    try {
      audioLevelAvailableRef.current = true
      const context = new AudioContextConstructor()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.72
      const source = context.createMediaStreamSource(stream)
      const samples = new Uint8Array(analyser.fftSize)
      source.connect(analyser)
      audioLevelContextRef.current = context
      audioLevelSourceRef.current = source

      const sample = () => {
        analyser.getByteTimeDomainData(samples)
        let sum = 0
        for (const value of samples) {
          const centered = (value - 128) / 128
          sum += centered * centered
        }
        const rms = Math.sqrt(sum / samples.length)
        const level = clamp((rms - 0.012) * 8.5, 0, 1)
        const smoothed = audioLevelValueRef.current * 0.62 + level * 0.38
        audioLevelValueRef.current = smoothed
        if (liveTranscriptActiveRef.current) liveSegmentPeakRef.current = Math.max(liveSegmentPeakRef.current, smoothed)
        publishMicrophoneLevel(smoothed)
        audioLevelFrameRef.current = window.requestAnimationFrame(sample)
      }

      audioLevelFrameRef.current = window.requestAnimationFrame(sample)
    } catch {
      stopAudioLevelMonitor()
    }
  }

  async function startRecording(target?: {
    id: string
    apply?: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void
    control?: HTMLInputElement | HTMLTextAreaElement | null
    selection?: TextSelectionRange | null
  }) {
    if (!workspaceReady || recording || transcribing) return
    if (liveTranscriptId || liveTranscriptActiveRef.current || nativeSpeechSessionRef.current?.kind === 'live') {
      // Dictation and live transcript share the microphone (and, natively, one
      // speech session): starting dictation would silently end the recording.
      showAppError(appErrorCodeEntry('stop-live-before-dictating', 'Dictation'), { supersedes: 'transcription' })
      return
    }
    const token = startGateRef.current.begin('dictation')
    if (token === null) return
    try {
      await startRecordingWithToken(target, token)
    } finally {
      startGateRef.current.finish(token)
    }
  }

  async function startRecordingWithToken(target: NativeOneShotTarget | undefined, token: number) {
    const api = platformApi()
    if (selectedNativeSpeechBackend() && canUseNativeSpeech()) {
      await startNativeRecording(target ?? null, token)
      return
    }
    if (selectedNativeSpeechBackend() && !api?.transcribeAudio) {
      reportNativeSpeechUnavailable()
      return
    }
    if (!api?.transcribeAudio && canUseNativeSpeech()) {
      await startNativeRecording(target ?? null, token)
      return
    }
    if (!api?.transcribeAudio) {
      showAppError(appErrorCodeEntry('audio-transcript-unavailable', 'Audio'), { supersedes: 'transcription' })
      return
    }

    try {
      const stream = await acquireMicrophoneStream(() => openMicrophoneStream(), startGateRef.current, token)
      if (!stream) return
      resolvePermissionDenied('microphone')
      setUpWithStream(stream, () => {
        audioStreamRef.current = stream
        startAudioLevelMonitor(stream)
        audioChunksRef.current = []
        discardRecordingRef.current = false
        transcriptTargetRef.current = target ?? null
        setActiveTranscriptTarget(target?.id ?? null)
        const recorder = createRecordedAudioRecorder(stream)
        recorderRef.current = recorder
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) audioChunksRef.current.push(event.data)
        }
        recorder.onstop = () => {
          const mimeType = recorder.mimeType || 'audio/webm'
          const blob = new Blob(audioChunksRef.current, { type: mimeType })
          const shouldDiscard = discardRecordingRef.current
          discardRecordingRef.current = false
          audioChunksRef.current = []
          stopAudioLevelMonitor()
          audioStreamRef.current?.getTracks().forEach((track) => track.stop())
          audioStreamRef.current = null
          recorderRef.current = null
          if (shouldDiscard) {
            setDictationEvent('discard')
            transcriptTargetRef.current = null
            setActiveTranscriptTarget(null)
            return
          }
          void transcribeBlob(blob, mimeType)
        }
        recorder.start(250)
      }, () => {
        stopAudioLevelMonitor()
        audioStreamRef.current = null
        recorderRef.current = null
      })
      setDictationEvent('started')
    } catch (error) {
      setDictationEvent('reset')
      transcriptTargetRef.current = null
      setActiveTranscriptTarget(null)
      showStartError('Microphone', error, 'audio-recording-start-failed')
    }
  }

  function stopRecording() {
    if (cancelDictationStart()) return
    if (!recording) return
    if (nativeSpeechSessionRef.current?.kind === 'oneshot') {
      void stopNativeRecording()
      return
    }
    try { recorderRef.current?.requestData?.() } catch {
      // best-effort: a recorder that is already stopping has no more data
    }
    recorderRef.current?.stop()
  }

  function discardRecording() {
    if (cancelDictationStart()) return
    if (!recording) return
    if (nativeSpeechSessionRef.current?.kind === 'oneshot') {
      void stopNativeRecording({ discard: true })
      return
    }
    discardRecordingRef.current = true
    try { recorderRef.current?.requestData?.() } catch {
      // best-effort: a recorder that is already stopping has no more data
    }
    recorderRef.current?.stop()
  }

  async function transcribeBlob(blob: Blob, mimeType: string) {
    const api = platformApi()
    if (!api?.transcribeAudio) {
      setDictationEvent('discard')
      return
    }
    setDictationEvent('stop')
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const backend = await usableTranscriptBackend(transcriptBackend)
      const result = await api.transcribeAudio(bytes, mimeType, { backend, language: transcriptLanguage, requireOnDevice: backend === 'apple-speech' && transcriptOnDeviceOnly })
      if (!acceptedTranscript(result)) {
        clearSendWhenTranscribedForActiveTarget()
        if (isNoSpeechTranscriptResult(result)) return
        showAppError(appErrorCodeEntry('low-confidence-transcript', 'Transcript', { detail: transcriptFailureText(result.reason) }), { supersedes: 'transcription' })
        return
      }
      const text = result.text.trim()
      applyTranscriptTextToTarget(text, transcriptTargetRef.current)
    } catch (error) {
      clearSendWhenTranscribedForActiveTarget()
      showAppError(appErrorEntry('Transcript', error, 'audio-transcribe-failed'), { supersedes: 'transcription' })
    } finally {
      transcriptTargetRef.current = null
      setActiveTranscriptTarget(null)
      setDictationEvent('finished')
    }
  }

  async function startLiveTranscript(record: TranscriptRecord) {
    if (!workspaceReady || liveTranscriptId || recording || transcribing) return
    const token = startGateRef.current.begin('live')
    if (token === null) return
    try {
      await startLiveTranscriptWithToken(record, token)
    } finally {
      startGateRef.current.finish(token)
    }
  }

  async function startLiveTranscriptWithToken(record: TranscriptRecord, token: number) {
    const api = platformApi()
    if (selectedNativeSpeechBackend() && canUseNativeStreamingLiveTranscription()) {
      if (!transcriptEditorState(record).valid) return
      await startNativeStreamingLiveTranscript(record, token)
      return
    }
    if (selectedNativeSpeechBackend() && !api?.transcribeAudio) {
      if (!transcriptEditorState(record).valid) return
      reportNativeSpeechUnavailable()
      return
    }
    if (!api?.transcribeAudio) {
      showAppError(appErrorCodeEntry('audio-transcript-unavailable', 'Audio'), { supersedes: 'transcription' })
      return
    }
    if (!transcriptEditorState(record).valid) return
    try {
      const stream = await acquireMicrophoneStream(() => openMicrophoneStream(), startGateRef.current, token)
      if (!stream) return
      resolvePermissionDenied('microphone')
      setUpWithStream(stream, () => {
        liveStreamRef.current = stream
        startAudioLevelMonitor(stream)
        liveTranscriptActiveRef.current = true
        liveSegmentPeakRef.current = 0
        liveChunkController().reset()
        delete liveTranscriptLastWordAtRef.current[record.id]
          setTranscriptLiveNotice(record.id, { kind: 'listening', message: 'Recording' })
        clearTranscriptTaskExtractionState(record.id)
        setLiveTranscriptId(record.id)
        startLiveTranscriptSegment(record.id, stream)
      }, () => {
        clearLiveSegmentTimer()
        stopAudioLevelMonitor()
        liveStreamRef.current = null
        liveRecorderRef.current = null
      })
      void saveTranscriptDraft(record)
    } catch (error) {
      liveTranscriptActiveRef.current = false
      setLiveTranscriptId('')
      setTranscriptLiveNotice(record.id, { kind: 'error', message: 'Unable to start recording.' })
      showStartError('Microphone', error, 'live-transcript-start-failed')
    }
  }

  function startLiveTranscriptSegment(transcriptId: string, stream: MediaStream) {
    liveSegmentPeakRef.current = 0
    let chunks: Blob[] = []
    let chunkPeak = 0
    let hasSound = false
    const meter = new LiveTranscriptSegmentMeter(currentTimestampMs(), currentTimestampMs)
    let rotating = false
    const preferredMimeType = preferredRecordedAudioMimeType()
    const recorder = new MediaRecorder(stream, preferredMimeType ? { mimeType: preferredMimeType } : undefined)
    liveRecorderRef.current = recorder
    let markQueued: () => void = () => undefined
    const queued = new Promise<void>((resolve) => { markQueued = resolve })
    liveSegmentQueuedRef.current.set(recorder, queued)

    const checkSegment = () => {
      if (recorder.state === 'inactive' || liveRecorderRef.current !== recorder) return
      const slicePeak = liveSegmentPeakRef.current
      liveSegmentPeakRef.current = 0
      const segment = meter.consumeSlice(slicePeak, audioLevelAvailableRef.current)
      chunkPeak = segment.chunkPeak
      hasSound = segment.hasSound
      if (segment.shouldRotate) {
        rotateSegment()
      }
    }

    const timerId = window.setInterval(checkSegment, liveTranscriptSliceMs)
    liveSegmentTimerRef.current = timerId

    const stopSegment = (forRotation: boolean) => {
      if (recorder.state === 'inactive') return
      rotating = forRotation
      liveSegmentStopsRef.current.add(queued)
      recorder.stop()
    }

    const rotateSegment = () => {
      if (!liveTranscriptActiveRef.current || liveRecorderRef.current !== recorder) return
      startLiveTranscriptSegment(transcriptId, stream)
      stopSegment(true)
    }

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks = [...chunks, event.data]
      }
    }
    recorder.onstop = () => {
      window.clearInterval(timerId)
      if (liveSegmentTimerRef.current === timerId) liveSegmentTimerRef.current = null
      const mimeType = recorder.mimeType || 'audio/webm'
      if (hasSound && chunks.length > 0) {
        const audioBlob = new Blob(chunks, { type: mimeType })
        queueLiveTranscriptChunk(transcriptId, audioBlob, mimeType, chunkPeak)
      }
      liveSegmentStopsRef.current.delete(queued)
      markQueued()
      chunks = []
      chunkPeak = 0
      hasSound = false
      if (!rotating && liveRecorderRef.current === recorder) {
        liveRecorderRef.current = null
        liveStreamRef.current?.getTracks().forEach((track) => track.stop())
        liveStreamRef.current = null
        stopAudioLevelMonitor()
        setLiveTranscriptId('')
        setTranscriptLiveNotice(transcriptId, { kind: 'idle', message: liveChunkController().isTranscribing() ? 'Finishing the latest audio.' : 'Recording stopped.' })
      }
    }
    recorder.start()
    setRecordingStartedTranscriptIds((current) => new Set([...current, transcriptId]))
  }

  function stopLiveTranscript() {
    startGateRef.current.cancel('live')
    liveTranscriptActiveRef.current = false
    clearLiveSegmentTimer()
    if (nativeSpeechSessionRef.current?.kind === 'live') {
      void stopNativeLiveTranscript('Recording stopped.')
      return
    }
    if (liveRecorderRef.current && liveRecorderRef.current.state !== 'inactive') {
      liveRecorderRef.current.stop()
    } else finishLiveTranscriptStop()
  }

  function requestStopLiveTranscriptIfClosing(panelIds: Iterable<string>) {
    if (!liveTranscriptId) return
    const livePanelId = `transcript:${liveTranscriptId}`
    for (const panelId of panelIds) {
      if (panelId === livePanelId) {
        stopLiveTranscript()
        return
      }
    }
  }

  function panelIdForDictationTarget(target: string | null) {
    if (!target) return ''
    if (target.startsWith('composer:')) {
      return `chat:${target.slice('composer:'.length)}`
    }
    if (target === 'composer') {
      const activeId = focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
      const activePanel = workspacePanelsRef.current.find((panel) => panel.id === activeId)
      if (activePanel?.type === 'chat') return activePanel.id
      return workspacePanelsRef.current.find((panel) => panel.type === 'chat')?.id ?? ''
    }
    if (target === 'settings:system-prompt') return 'utility:settings'
    const [kind, id] = target.split(':')
    if (!kind || id === undefined) return ''
    return `${kind}:${id}`
  }

  function stopOneShotRecordingIfClosing(panelIds: Iterable<string>) {
    const activePanelId = panelIdForDictationTarget(activeTranscriptTarget)
    if (!activePanelId || !Array.from(panelIds).includes(activePanelId)) return
    if (nativeSpeechSessionRef.current?.kind === 'oneshot') {
      void stopNativeRecording({ discard: true })
      return
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardRecordingRef.current = true
      recorderRef.current.stop()
    } else {
      audioStreamRef.current?.getTracks().forEach((track) => track.stop())
      audioStreamRef.current = null
      recorderRef.current = null
      if (startGateRef.current.pendingKind() === 'dictation') startGateRef.current.cancel('dictation')
      transcriptTargetRef.current = null
      setActiveTranscriptTarget(null)
      setDictationEvent('reset')
      stopAudioLevelMonitor()
    }
  }

  async function stopAllTranscriptionActivity(reason?: string) {
    const stopMessage = transcriptionStopMessageForFlushReason(reason ?? '')
    startGateRef.current.cancel()
    liveTaskSuggestionScheduler().clear()
    liveTranscriptActiveRef.current = false
    clearLiveSegmentTimer()

    const nativeSession = nativeSpeechSessionRef.current
    if (nativeSession?.kind === 'oneshot') {
      await stopNativeRecording({ discard: true })
    } else if (nativeSession?.kind === 'live') {
      await stopNativeLiveTranscript(stopMessage)
    }

    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardRecordingRef.current = true
      recorderRef.current.stop()
    } else {
      audioStreamRef.current?.getTracks().forEach((track) => track.stop())
      audioStreamRef.current = null
      recorderRef.current = null
      transcriptTargetRef.current = null
      setActiveTranscriptTarget(null)
      setDictationEvent('reset')
    }

    const liveRecorder = liveRecorderRef.current
    if (liveRecorder && liveRecorder.state !== 'inactive') {
      // Its last chunk is queued in onstop, after this returns: wait for it below.
      const queued = liveSegmentQueuedRef.current.get(liveRecorder)
      if (queued) liveSegmentStopsRef.current.add(queued)
      liveRecorder.stop()
    } else {
      finishLiveTranscriptStop(stopMessage)
    }

    // A quit or vault switch flushes right after this: the last chunks are transcribed and
    // appended first (bounded), so their text reaches the vault they were recorded in.
    const deadline = currentTimestampMs() + liveTranscriptStopDrainMs
    await settledWithin([...liveSegmentStopsRef.current], liveTranscriptStopDrainMs)
    const drained = await liveChunkController().drain(Math.max(0, deadline - currentTimestampMs()))
    if (!drained) {
      showAppError(appErrorCodeEntry('live-transcript-unfinished', 'Live transcript'), { supersedes: 'transcription' })
    }
    liveChunkController().reset()
    stopAudioLevelMonitor()
  }

  function queueLiveTranscriptChunk(transcriptId: string, blob: Blob, mimeType: string, segmentPeak = 0) {
    liveChunkController().queue(
      { transcriptId, vaultPath: vaultPathRef.current, retryId: `poutine-speech-${crypto.randomUUID()}`, blob, mimeType, peak: segmentPeak },
      { serializeTranscription: selectedNativeSpeechBackend() },
    )
  }

  // Every live segment is disjoint audio — one recorder chunk (desktop: the
  // next recorder starts as the previous stops, so no audio is heard twice) or
  // one native streaming final (LiveStreamingTranscriptSession already dedupes
  // a final against the partial it flushed) — so it is appended verbatim, and
  // real repeats like "Yes. … Yes." survive.
  // `options.onSaved` (E2 speech journal): told whether the transcript holding
  // this text was durably saved; text that adds nothing counts as saved.
  // `options.journal`: the native journal segment this text is; the same save
  // records it in the transcript's `speechSegments`, so it is never appended twice.
  // `options.loaded`: the transcript as just read from the vault (recovery of a
  // transcript this window has not loaded).
  function appendLiveTranscriptResult(transcriptId: string, segmentText: string, recognizedAt: number, options: LiveAppendOptions = {}) {
    const { onSaved, journal } = options
    const loaded = options.loaded ?? transcriptById.get(transcriptId)
    const draftedText = draftFieldRef<string | undefined>(transcriptId, 'transcript', undefined)
    if (!loaded && draftedText === undefined && draftFieldRef<unknown>(transcriptId, 'date', undefined) === undefined) {
      // Neither loaded nor an open draft (its vault closed, or it was never opened here):
      // appending would make up a one-segment transcript, so the text is refused.
      onSaved?.(false)
      return
    }
    const baseTranscript = draftedText ?? loaded?.transcript ?? ''
    const separator = separatorForLiveTranscriptAppend(baseTranscript, liveTranscriptLastWordAtRef.current[transcriptId], recognizedAt)
    const appended = options.placeholder
      ? { text: segmentText, nextTranscript: appendTranscriptValue(baseTranscript, segmentText, separator) }
      : appendLiveSegment(baseTranscript, segmentText, separator)
    if (!appended) {
      onSaved?.(true)
      return
    }
    const { text, nextTranscript } = appended
    liveTranscriptLastWordAtRef.current = { ...liveTranscriptLastWordAtRef.current, [transcriptId]: recognizedAt }
    patchDraft(transcriptId, 'transcript', nextTranscript)
    const overrides: Partial<Pick<TranscriptRecord, 'transcript' | 'speechSegments'>> = { transcript: nextTranscript }
    if (journal) {
      const speechSegments = speechSegmentsWith(draftFieldRef(transcriptId, 'speechSegments', loaded?.speechSegments), journal)
      patchDraft(transcriptId, 'speechSegments', speechSegments)
      overrides.speechSegments = speechSegments
    }
    // A journaled segment's save is in flight until it settles: recovery leaves its recording alone.
    const settle = journal ? trackJournalSave(journal.recordingId) : () => undefined
    let settled = false
    const report = (persisted: boolean) => {
      if (settled) return
      settled = true
      settle()
      onSaved?.(persisted)
    }
    const callbacks = { onPersisted: () => report(true), onFailed: () => report(false) }
    const saving = options.loaded && !transcriptById.has(transcriptId)
      ? saveTranscriptDraft(options.loaded, overrides, { ...callbacks, previous: options.loaded })
      : saveTranscriptDraftById(transcriptId, overrides, callbacks)
    void (async () => {
      const pending = Promise.resolve(saving)
      let ok: Awaited<typeof pending>
      try {
        ok = await pending
      } catch {
        return report(false)
      }
      if (ok === false) report(false)
    })()
    if (options.placeholder) return
    setTranscriptLiveNotice(transcriptId, { kind: 'added', message: `Added ${text.split(/\s+/).filter(Boolean).length.toLocaleString()} words.` })
    scheduleTaskSuggestion(transcriptId, nextTranscript)
  }
  appendLiveTranscriptResultRef.current = appendLiveTranscriptResult

  function trackJournalSave(recordingId: string) {
    journalSavesInFlightRef.current.set(recordingId, (journalSavesInFlightRef.current.get(recordingId) ?? 0) + 1)
    return () => {
      const left = (journalSavesInFlightRef.current.get(recordingId) ?? 1) - 1
      if (left > 0) journalSavesInFlightRef.current.set(recordingId, left)
      else journalSavesInFlightRef.current.delete(recordingId)
    }
  }

  // E2 (iOS): the final is in a saved transcript (with its index in
  // `speechSegments`): let the native journal drop it.
  function acknowledgeSpeechJournal(journal: LiveStreamingJournalKey) {
    void platformMethod('acknowledgeSpeechJournal')?.(journal.recordingId, journal.segmentIndex)?.catch((error: unknown) => { logRuntimeError('speech.journal_ack_failed', error) })
  }

  // E2 (iOS): after a kill during background recording, recover journaled
  // finals the web view never committed (on launch and on every resume),
  // reading a transcript this window has not loaded from the vault.
  const recoveryLoadedRef = useRef(new Map<string, TranscriptRecord>())
  useSpeechJournalRecovery({
    enabled: workspaceReady && Boolean(platformMethod('pendingSpeechJournal')),
    busy: (recordingId) => (
      (nativeSpeechSessionRef.current?.kind === 'live' && liveRecordingIdRef.current === recordingId)
      || journalSavesInFlightRef.current.has(recordingId)
    ),
    transcript: async (ownerId) => {
      const record = transcriptById.get(ownerId) ?? recoveryLoadedRef.current.get(ownerId)
      const draftedText = draftFieldRef<string | undefined>(ownerId, 'transcript', undefined)
      if (record || draftedText !== undefined) {
        return {
          text: draftedText ?? record?.transcript ?? '',
          speechSegments: draftFieldRef(ownerId, 'speechSegments', record?.speechSegments),
        }
      }
      const loadedObject = await loadTranscript(ownerId)
      if (!loadedObject || !('taskSuggestions' in loadedObject)) return null
      const fromVault = loadedObject
      recoveryLoadedRef.current.set(ownerId, fromVault)
      return { text: fromVault.transcript, speechSegments: fromVault.speechSegments }
    },
    commit: (ownerId, segment) => new Promise<void>((resolve, reject) => {
      appendLiveTranscriptResultRef.current(ownerId, segment.text, segment.recordedAt, {
        journal: { recordingId: segment.recordingId, segmentIndex: segment.index },
        loaded: transcriptById.has(ownerId) ? undefined : recoveryLoadedRef.current.get(ownerId),
        onSaved: (persisted) => {
          if (persisted) resolve()
          else reject(new Error('The transcript could not be saved.'))
        },
      })
    }),
  })

  // "Retry transcription" (desktop, E2): the recovered text of a failed chunk
  // replaces its marker, where the chunk was recorded (an older transcript with
  // no marker gets it at the end). Resolves once the transcript is saved, so the
  // kept audio is deleted only then; rejects when nothing was saved.
  function placeRecoveredTranscriptText(transcriptId: string, retryId: string, text: string) {
    return new Promise<void>((resolve, reject) => {
      const onSaved = (persisted: boolean) => (persisted ? resolve() : reject(new Error('The transcript could not be saved.')))
      const loaded = transcriptById.get(transcriptId)
      const base = draftFieldRef<string | undefined>(transcriptId, 'transcript', loaded?.transcript)
      const placed = base === undefined ? null : replaceUntranscribedAudioMarker(base, retryId, text)
      if (placed === null) {
        if (!text.trim()) resolve()
        else appendLiveTranscriptResultRef.current(transcriptId, text, currentTimestampMs(), { onSaved })
        return
      }
      patchDraft(transcriptId, 'transcript', placed)
      const saving = saveTranscriptDraftById(transcriptId, { transcript: placed }, { onPersisted: () => onSaved(true), onFailed: () => onSaved(false) })
      void (async () => {
        const pending = Promise.resolve(saving)
        let ok: Awaited<typeof pending>
        try {
          ok = await pending
        } catch {
          return onSaved(false)
        }
        if (ok === false) onSaved(false)
      })()
      if (text.trim()) scheduleTaskSuggestion(transcriptId, placed)
    })
  }

  function scheduleTaskSuggestion(transcriptId: string, transcript: string) {
    liveTaskSuggestionScheduler().schedule(transcriptId, transcript)
  }

  function scheduleTaskSuggestionFromCurrentTranscript(transcriptId: string) {
    if (!transcriptId) return
    const transcript = draftFieldRef(
      transcriptId,
      'transcript',
      transcriptById.get(transcriptId)?.transcript ?? '',
    )
    if (transcript.trim()) scheduleTaskSuggestion(transcriptId, transcript)
  }

  async function suggestTasksForTranscript(transcriptId: string, transcript: string) {
    const trimmed = transcript.trim()
    if (!trimmed) return
    const requestId = (transcriptTaskExtractionRequestRef.current[transcriptId] ?? 0) + 1
    transcriptTaskExtractionRequestRef.current = { ...transcriptTaskExtractionRequestRef.current, [transcriptId]: requestId }
    setTranscriptTaskExtractionState(transcriptId, true, { kind: 'extracting', message: 'Extracting tasks.' })
    try {
      const input = transcriptTextWithoutMarkers(trimmed).slice(-8000)
      const currentDate = transcriptById.get(transcriptId)?.date || localDateKey()
      const { result } = await callOfficialTaskExtractor('transcript-task-suggestions', 'user_transcript_tasks', input, currentDate)
      if (transcriptTaskExtractionRequestRef.current[transcriptId] !== requestId) return
      if (result.parseError || result.validationStatus === 'invalid') {
        // The status line reports it; the saved suggestions are never touched.
        const issue = result.validationIssues?.[0] || result.parseError || 'The official extractor returned invalid YAML.'
        setTranscriptTaskExtractionState(transcriptId, false, { kind: 'error', message: `Task extraction failed: ${issue}` })
        return
      }
      const count = result.actual.length
      setTranscriptTaskExtractionState(transcriptId, false, { kind: 'complete', message: `Completed extracting ${count.toLocaleString()} ${count === 1 ? 'task' : 'tasks'}.` })
      const record = transcriptById.get(transcriptId)
      const existingText = draftFieldRef<string | undefined>(transcriptId, 'suggestion', record ? formatTaskSuggestions(record.taskSuggestions) : undefined)
      // Neither loaded nor drafted: what the file holds is unknown, so nothing is merged into it.
      if (existingText === undefined) return
      // A row the user is still typing (no title yet) stays in the draft; the file gets titled rows.
      const merged = mergeExtractedTaskSuggestions(parseTaskSuggestionDraft(existingText, { allowEmptyTitle: true }), result.actual)
      if (!merged) return
      patchDraft(transcriptId, 'taskSuggestions', formatTaskSuggestions(merged))
      void saveTranscriptDraftById(transcriptId, { taskSuggestions: merged.filter((suggestion) => suggestion.title.trim()) })
    } catch (error) {
      if (transcriptTaskExtractionRequestRef.current[transcriptId] !== requestId) return
      const message = errorMessageOr(error, 'Unable to query local Qwen model.')
      showServerConnectionError(error)
      setTranscriptTaskExtractionState(transcriptId, false, { kind: 'error', message: `Task extraction failed: ${message}` })
    } finally {
      if (transcriptTaskExtractionRequestRef.current[transcriptId] === requestId) {
        setLiveTaskExtractionByTranscriptId((current) => {
          const state = current[transcriptId]
          if (!state?.pending) return current
          return {
            ...current,
            [transcriptId]: { ...state, pending: false },
          }
        })
      }
    }
  }

  function toggleRecording() {
    if (recording || startGateRef.current.pendingKind() === 'dictation') stopRecording()
    else void startRecording()
  }

  function toggleComposerRecording(chatId: string) {
    if (recording || startGateRef.current.pendingKind() === 'dictation') stopRecording()
    else void startRecording({ id: composerDictationTargetId(chatId) })
  }

  function appendComposerDictationText(targetId: string, text: string) {
    setComposerDictationByTargetId((current) => {
      const state = composerDictationStateFor(current, targetId)
      return {
        ...current,
        [targetId]: { ...state, text: state.text ? `${state.text}\n${text}` : text },
      }
    })
  }

  function setComposerTranscribedText(targetId: string, text: string) {
    setComposerDictationByTargetId((current) => ({
      ...current,
      [targetId]: { ...composerDictationStateFor(current, targetId), text },
    }))
  }

  function setComposerSendWhenTranscribed(targetId: string, sendWhenTranscribed: boolean) {
    setComposerDictationByTargetId((current) => ({
      ...current,
      [targetId]: { ...composerDictationStateFor(current, targetId), sendWhenTranscribed },
    }))
  }

  function clearSendWhenTranscribedForActiveTarget() {
    const targetId = transcriptTargetRef.current?.id ?? activeTranscriptTarget
    if (!targetId?.startsWith('composer:')) return
    setComposerSendWhenTranscribed(targetId, false)
  }

  function submitDuringDictation() {
    if (!recording && !transcribing) return
    const targetId = transcriptTargetRef.current?.id ?? activeTranscriptTarget
    if (targetId?.startsWith('composer:')) setComposerSendWhenTranscribed(targetId, true)
    if (recording) stopRecording()
  }

  function controlForDictationButton(button: HTMLButtonElement) {
    return button.closest('.dictatable-control, .array-reference-chip-input')?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea') ?? null
  }

  function selectionForControl(control: HTMLInputElement | HTMLTextAreaElement | null | undefined): TextSelectionRange | null {
    if (!control || typeof control.selectionStart !== 'number' || typeof control.selectionEnd !== 'number') return null
    return { start: control.selectionStart, end: control.selectionEnd }
  }

  function selectionForFocusedControl(control: HTMLInputElement | HTMLTextAreaElement | null | undefined): TextSelectionRange | null {
    if (!control || document.activeElement !== control) return null
    return selectionForControl(control)
  }

  function transcribeIntoValue(
    id: string,
    apply: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void,
    control?: HTMLInputElement | HTMLTextAreaElement | null,
    selection?: TextSelectionRange | null,
  ) {
    if (!workspaceReady || recording || transcribing) return
    void startRecording({ id, apply, control, selection })
  }

  function dictationButton(id: string, label: string, apply: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void) {
    // Hosts without the speech-capture capability (Android read-mostly MVP)
    // render no field dictation affordance at all.
    if (!platformCapabilities().speechCapture) return null
    const isActive = activeTranscriptTarget === id
    const isRecordingThisField = isActive && recording
    const isTranscribingThisField = isActive && transcribing
    if (!shouldRenderFieldDictationButton({
      enabled: fieldDictationButtonsEnabled,
      isActive,
      recording: isRecordingThisField,
      transcribing: isTranscribingThisField,
    })) return null
    const captureTarget = (button: HTMLButtonElement) => {
      const control = controlForDictationButton(button)
      dictationPendingTargetRef.current = { control, selection: selectionForControl(control) }
    }
    return (
      <FieldDictationControl
        label={label}
        workspaceReady={workspaceReady}
        recording={isRecordingThisField}
        transcribing={isTranscribingThisField}
        isActive={isActive}
        onCaptureTarget={captureTarget}
        onAction={(button) => {
          const pendingTarget = dictationPendingTargetRef.current
          const control = pendingTarget?.control ?? controlForDictationButton(button)
          const selection = pendingTarget?.selection ?? selectionForControl(control)
          dictationPendingTargetRef.current = null
          return isRecordingThisField ? stopRecording() : transcribeIntoValue(id, apply, control, selection)
        }}
        onDiscard={discardRecording}
      />
    )
  }

  const startTranscriptionJob = useMemo(() => transcriptionJobStarter(publishJobs), [publishJobs])

  /**
   * The chat composer's dictation (R25): its recording state, its readout and its
   * handlers, from the one owner. A composer shows a recording that targets it; the
   * only open chat also shows one started from another composer target.
   */
  function composerDictation(chatId: string, options: { onlyOpenChat: boolean }): ComposerDictation {
    const targetId = composerDictationTargetId(chatId)
    const active = activeTranscriptTarget === targetId
      || (options.onlyOpenChat && recording && activeTranscriptTarget?.startsWith('composer:') === true)
    const state = composerDictationStateFor(composerDictationByTargetId, targetId)
    const isRecording = recording && active
    const isTranscribing = transcribing && active
    return {
      recording: isRecording,
      transcribing: isTranscribing,
      readout: <ComposerDictationReadout recording={isRecording} transcribing={isTranscribing} onDiscard={discardRecording} />,
      toggle: () => toggleComposerRecording(chatId),
      discard: discardRecording,
      submitDuringDictation,
      transcribedText: state.text,
      consumeTranscribedText: () => setComposerTranscribedText(targetId, ''),
      sendAfterTranscript: state.sendWhenTranscribed,
      clearSendAfterTranscript: () => setComposerSendWhenTranscribed(targetId, false),
    }
  }

  useEffect(() => () => {
    startGateRef.current.cancel()
    cleanupNativeSpeechListeners()
    if (nativeSpeechSessionRef.current) {
      const api = platformApi()
      if (nativeSpeechSessionRef.current.kind === 'live') {
        // best-effort: stopping recognition when the session ends
        void api?.stopSpeechRecognition?.()?.catch(() => undefined)
      } else if (canUseNativeRecordedTranscription()) {
        // best-effort: stopping a recording when the session ends
        void api?.stopAudioTranscriptionRecording?.()?.catch(() => undefined)
      } else {
        // best-effort: stopping recognition when the session ends
        void api?.stopSpeechRecognition?.()?.catch(() => undefined)
      }
      nativeSpeechSessionRef.current = null
      liveStreamingSessionRef.current = null
    }
    recorderRef.current?.stop()
    if (audioLevelFrameRef.current) {
      window.cancelAnimationFrame(audioLevelFrameRef.current)
      audioLevelFrameRef.current = null
    }
    audioLevelSourceRef.current?.disconnect()
    audioLevelSourceRef.current = null
    // best-effort: closing the audio meter when recording stops
    void audioLevelContextRef.current?.close().catch(() => undefined)
    audioLevelContextRef.current = null
    audioLevelValueRef.current = 0
    audioStreamRef.current?.getTracks().forEach((track) => track.stop())
    liveTranscriptActiveRef.current = false
    clearLiveSegmentTimer()
    liveRecorderRef.current?.stop()
    liveStreamRef.current?.getTracks().forEach((track) => track.stop())
    liveChunkController().reset()
    liveSegmentPeakRef.current = 0
    liveTaskSuggestionScheduler().clear()
  }, [liveChunkController])

  return {
    recording,
    transcribing,
    setLiveTranscriptId,
    setRecordingStartedTranscriptIds,
    composerDictation,
    startTranscriptionJob,
    liveTranscriptId,
    recordingStartedTranscriptIds,
    liveTranscriptStateByTranscriptId,
    liveTaskExtractionByTranscriptId,
    activeTranscriptTarget,
    startRecording,
    stopRecording,
    discardRecording,
    startLiveTranscript,
    stopLiveTranscript,
    requestStopLiveTranscriptIfClosing,
    stopOneShotRecordingIfClosing,
    stopAllTranscriptionActivity,
    toggleRecording,
    transcribeIntoValue,
    dictationButton,
    placeRecoveredTranscriptText,
  }
}
