import { existsSync } from 'node:fs'
import type { SpeechFeature } from '../darwin/speech'
import { linuxToolPaths } from './components'

/**
 * Linux has no Apple speech helper. whisper.cpp transcription is `whisper-cli`
 * from the Linux tool paths. `available` stays false so main does not construct
 * SpeechHelperHost.
 */
export const linuxSpeech: SpeechFeature = {
  available: false,
  executable: null,
}

export type LinuxSpeechEngine = {
  id: 'whisper-cpp'
  available: boolean
  executable: string | null
}

/** The installed whisper.cpp binary, or unavailable when none of the Linux tool paths exist. */
export function linuxSpeechEngine(exists: (path: string) => boolean = existsSync): LinuxSpeechEngine {
  const executable = linuxToolPaths()['whisper-cpp'].find((path) => exists(path)) ?? null
  return { id: 'whisper-cpp', available: executable !== null, executable }
}
