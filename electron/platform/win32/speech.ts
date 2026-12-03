import type { SpeechFeature } from '../darwin/speech'

/**
 * Windows has no Apple speech helper. whisper.cpp transcription is a separate
 * command (`whisper-cli.exe -m -f`), resolved from the Windows tool paths.
 * `available` stays false so main does not construct SpeechHelperHost.
 */
export const windowsSpeech: SpeechFeature = {
  available: false,
  executable: null,
}
