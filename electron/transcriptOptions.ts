/**
 * Renderer-supplied transcription options (SEC-1): `audio:transcribe` and the
 * retry run name a backend and a language, and the language ends up in a
 * command line and in the Python source main runs for MLX Whisper. Both are
 * checked against their enums; a missing one takes the default, anything
 * else is refused.
 */
import type { TranscriptBackend, TranscriptLanguage } from '../src/domain/types'

const transcriptBackends: readonly TranscriptBackend[] = ['apple-speech', 'whisper-cpp', 'mlx-whisper', 'distil-whisper', 'canary', 'granite-speech']
const transcriptLanguages: readonly TranscriptLanguage[] = ['en', 'auto']

export function transcriptBackendOption(value: unknown): TranscriptBackend {
  // Recorded-file transcription. Live capture defaults to Apple SpeechAnalyzer
  // (transcriptBackendFromSettings on Mac, iPhone, and iPad). This process does
  // not transcribe files with Apple Speech — an omitted backend stays the
  // whisper.cpp CPU fallback. MLX Whisper large-v3-turbo stays optional.
  if (value === undefined || value === null) return 'whisper-cpp'
  if (typeof value === 'string' && (transcriptBackends as readonly string[]).includes(value)) return value as TranscriptBackend
  throw new Error('Unknown transcription backend.')
}

export function transcriptLanguageOption(value: unknown): TranscriptLanguage {
  if (value === undefined || value === null) return 'en'
  if (typeof value === 'string' && (transcriptLanguages as readonly string[]).includes(value)) return value as TranscriptLanguage
  throw new Error('Unknown transcription language.')
}
