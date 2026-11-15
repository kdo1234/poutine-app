// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { liveTranscriptAudioUnavailableMaxChunkMs, liveTranscriptChunkSilenceMs, liveTranscriptMaxChunkMs } from './runtimeConfig'
import {
  composerDictationStateFor,
  composerDictationTargetId,
  preferredRecordedAudioMimeType,
  shouldRenderFieldDictationButton,
  transcriptLiveStatusFor,
  transcriptTaskExtractionStatusFor,
} from './transcriptionState'
import { shouldRotateLiveTranscriptSegment } from './liveTranscriptController'

describe('preferredRecordedAudioMimeType', () => {
  it('prefers explicit Opus WebM recordings for browser-recorded dictation', () => {
    const originalMediaRecorder = globalThis.MediaRecorder
    class MockMediaRecorder {
      static isTypeSupported(type: string) {
        return type === 'audio/webm;codecs=opus' || type === 'audio/webm'
      }
    }
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder

    try {
      expect(preferredRecordedAudioMimeType()).toBe('audio/webm;codecs=opus')
    } finally {
      globalThis.MediaRecorder = originalMediaRecorder
    }
  })

  it('falls back to plain WebM when Opus WebM is unavailable', () => {
    const originalMediaRecorder = globalThis.MediaRecorder
    class MockMediaRecorder {
      static isTypeSupported(type: string) {
        return type === 'audio/webm'
      }
    }
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder

    try {
      expect(preferredRecordedAudioMimeType()).toBe('audio/webm')
    } finally {
      globalThis.MediaRecorder = originalMediaRecorder
    }
  })
})

describe('shouldRenderFieldDictationButton', () => {
  it('renders inactive field dictation buttons when enabled', () => {
    expect(shouldRenderFieldDictationButton({
      enabled: true,
      isActive: false,
      recording: false,
      transcribing: false,
    })).toBe(true)
  })

  it('hides inactive field dictation buttons when disabled', () => {
    expect(shouldRenderFieldDictationButton({
      enabled: false,
      isActive: false,
      recording: false,
      transcribing: false,
    })).toBe(false)
  })

  it('keeps an active field dictation session visible when disabled', () => {
    expect(shouldRenderFieldDictationButton({
      enabled: false,
      isActive: true,
      recording: true,
      transcribing: false,
    })).toBe(true)
    expect(shouldRenderFieldDictationButton({
      enabled: false,
      isActive: true,
      recording: false,
      transcribing: true,
    })).toBe(true)
  })
})

describe('shouldRotateLiveTranscriptSegment', () => {
  it('does not rotate immediately just because audio level is unavailable', () => {
    expect(shouldRotateLiveTranscriptSegment({
      hasSound: true,
      silenceMs: 0,
      chunkMs: liveTranscriptAudioUnavailableMaxChunkMs - 1,
      audioLevelUnavailable: true,
    })).toBe(false)
  })

  it('rotates on silence, max chunk duration, or the unavailable-audio max window after sound', () => {
    expect(shouldRotateLiveTranscriptSegment({
      hasSound: true,
      silenceMs: liveTranscriptChunkSilenceMs,
      chunkMs: 250,
    })).toBe(true)
    expect(shouldRotateLiveTranscriptSegment({
      hasSound: true,
      silenceMs: 0,
      chunkMs: liveTranscriptMaxChunkMs,
    })).toBe(true)
    expect(shouldRotateLiveTranscriptSegment({
      hasSound: true,
      silenceMs: 0,
      chunkMs: liveTranscriptAudioUnavailableMaxChunkMs,
      audioLevelUnavailable: true,
    })).toBe(true)
  })
})

describe('transcriptTaskExtractionStatusFor', () => {
  it('returns extraction status only for the matching transcript', () => {
    const states = {
      transcript_active: {
        pending: true,
        notice: { kind: 'extracting' as const, message: 'Extracting tasks.' },
      },
    }

    expect(transcriptTaskExtractionStatusFor(states, 'transcript_active')).toEqual(states.transcript_active)
    expect(transcriptTaskExtractionStatusFor(states, 'transcript_other')).toEqual({
      pending: false,
      notice: { kind: 'idle', message: '' },
    })
  })
})

describe('transcriptLiveStatusFor', () => {
  it('returns live audio status only for the matching transcript', () => {
    const states = {
      transcript_active: {
        transcribing: true,
        notice: { kind: 'processing' as const, message: 'Processing the latest audio.' },
      },
    }

    expect(transcriptLiveStatusFor(states, 'transcript_active')).toEqual(states.transcript_active)
    expect(transcriptLiveStatusFor(states, 'transcript_other')).toEqual({
      transcribing: false,
      notice: { kind: 'idle', message: 'Ready to record' },
    })
  })
})

describe('composerDictationStateFor', () => {
  it('keys composer dictation state by chat target id', () => {
    const chatA = composerDictationTargetId('chat_a')
    const chatB = composerDictationTargetId('chat_b')
    const states = {
      [chatA]: { text: 'hello from A', sendWhenTranscribed: true },
    }

    expect(chatA).toBe('composer:chat_a')
    expect(composerDictationStateFor(states, chatA)).toEqual(states[chatA])
    expect(composerDictationStateFor(states, chatB)).toEqual({ text: '', sendWhenTranscribed: false })
  })
})
