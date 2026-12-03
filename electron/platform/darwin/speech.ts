import { join } from 'node:path'

export type SpeechExecutableInput = {
  devOverride: string | null
  isPackaged: boolean
  cwd: string
  resourcesPath: string
  exists: (path: string) => boolean
}

/** The Mac speech helper binary. This is the path main resolved before the owner. */
export function macSpeechExecutable(input: SpeechExecutableInput): string {
  if (input.devOverride) return input.devOverride
  if (!input.isPackaged) {
    const releasePath = join(input.cwd, 'mac/BluetoothSyncHelper/.build/release/PoutineSpeechHelper')
    if (input.exists(releasePath)) return releasePath
    return join(input.cwd, 'mac/BluetoothSyncHelper/.build/debug/PoutineSpeechHelper')
  }
  return join(input.resourcesPath, 'PoutineSpeechHelper')
}

export type SpeechFeature = {
  available: boolean
  executable: ((input: SpeechExecutableInput) => string) | null
}

export const macSpeech: SpeechFeature = {
  available: true,
  executable: macSpeechExecutable,
}
