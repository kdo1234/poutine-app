import type { ReactNode } from 'react'
import type { LiveTaskExtractionNotice, LiveTranscriptNotice } from './types'

export type LiveTaskExtractionStateByTranscriptId = Record<string, { pending: boolean; notice: LiveTaskExtractionNotice }>
/** `ghostText`: the live, not yet committed partial (SpeechAnalyzer volatile result) shown after the transcript. */
export type LiveTranscriptStateByTranscriptId = Record<string, { transcribing: boolean; notice: LiveTranscriptNotice; ghostText?: string }>
export type ComposerDictationStateByTargetId = Record<string, { text: string; sendWhenTranscribed: boolean }>

/** One chat composer's dictation, from the owner (`useTranscription().composerDictation`). */
export type ComposerDictation = {
  recording: boolean
  transcribing: boolean
  /** The composer's `dictation-panel` while recording or transcribing; null otherwise. */
  readout: ReactNode
  toggle: () => void
  discard: () => void
  submitDuringDictation: () => void
  transcribedText: string
  consumeTranscribedText: () => void
  sendAfterTranscript: boolean
  clearSendAfterTranscript: () => void
}

export function preferredRecordedAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return ''
  return MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported?.('audio/webm')
      ? 'audio/webm'
      : ''
}

export function shouldRenderFieldDictationButton(options: { enabled: boolean; isActive: boolean; recording: boolean; transcribing: boolean }) {
  return options.enabled || (options.isActive && (options.recording || options.transcribing))
}

export function transcriptTaskExtractionStatusFor(states: LiveTaskExtractionStateByTranscriptId, transcriptId: string) {
  return states[transcriptId] ?? {
    pending: false,
    notice: { kind: 'idle' as const, message: '' },
  }
}

export function transcriptLiveStatusFor(states: LiveTranscriptStateByTranscriptId, transcriptId: string) {
  return states[transcriptId] ?? {
    transcribing: false,
    notice: { kind: 'idle' as const, message: 'Ready to record' },
  }
}

export function composerDictationTargetId(chatId: string) {
  return `composer:${chatId}`
}

export function composerDictationStateFor(states: ComposerDictationStateByTargetId, targetId: string) {
  return states[targetId] ?? { text: '', sendWhenTranscribed: false }
}

/**
 * One dictation. `recording` and `transcribing` cannot both be true: a stop
 * leaves recording, and a late start does not re-enter it from transcribing.
 */
export type DictationPhase = 'idle' | 'recording' | 'transcribing'

export type DictationPhaseEvent = 'started' | 'stop' | 'discard' | 'finished' | 'reset'

export function transitionDictationPhase(phase: DictationPhase, event: DictationPhaseEvent): DictationPhase {
  switch (event) {
    case 'started':
      return phase === 'idle' ? 'recording' : phase
    case 'stop':
      return phase === 'recording' ? 'transcribing' : phase
    case 'discard':
      return phase === 'recording' ? 'idle' : phase
    case 'finished':
      return phase === 'transcribing' ? 'idle' : phase
    case 'reset':
      return 'idle'
  }
}
