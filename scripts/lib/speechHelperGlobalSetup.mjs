// A Vitest `globalSetup` of the `native-vision` project (vitest.config.ts), so it runs only in a run
// that has one of that project's files: prepares text recognition for the speech helper the
// real-Vision test drives, before any test starts (scripts/lib/speechHelperPreparation.mjs).
import { hostPlatform } from '../../electron/platform/host.ts'
import { builtSpeechHelper, prepareSpeechHelper } from './speechHelperPreparation.mjs'

export default async function setup() {
  if (hostPlatform() !== 'darwin') return
  const { path, skipReason } = builtSpeechHelper()
  if (path && !skipReason) await prepareSpeechHelper(path)
}
