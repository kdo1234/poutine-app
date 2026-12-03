// The built Mac speech helper the real-Vision test drives, and the one-time preparation of its
// text recognition (`PoutineSpeechHelper --prepare-recognition`).
//
// macOS compiles Vision's text models for the helper's signing identifier on its first page: 28-55 s,
// against about 0.3 s once compiled. The compiled models outlive a rebuild with the same identifier,
// but not always the hours between two runs: a gate's debug helper, unchanged since its build, read
// its first page cold. So the preparation runs where the helper is built (scripts/build-speech-helper.mjs)
// and again right before a vitest run that reads pages with it (the `native-vision` project's globalSetup),
// outside every test's timeout; the test then times only the reading of its page.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { runWithTimeout } from './runWithTimeout.mjs'

/** The deadline of one preparation: a cold compile on a loaded Mac took 55 s. */
export const speechHelperPreparationTimeoutMs = 5 * 60_000

/** The newest modification time under `dir` (0 when it does not exist). */
function newestMtimeMs(dir) {
  if (!existsSync(dir)) return 0
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs)
  }
  return newest
}

/**
 * The speech helper a test in checkout `root` runs: POUTINE_SPEECH_HELPER when set (trusted as
 * given), else the release build, else the debug build. `skipReason` is empty when it can run; a
 * helper older than the Swift it is built from (the helper package and the shared recognizer)
 * answers nothing to newer commands, so it is reported as stale instead of being run.
 */
export function builtSpeechHelper(root = process.cwd(), env = process.env) {
  const path = env.POUTINE_SPEECH_HELPER
    || ['release', 'debug'].map((config) => join(root, 'mac/BluetoothSyncHelper/.build', config, 'PoutineSpeechHelper')).find((candidate) => existsSync(candidate))
  if (!path) return { path: undefined, skipReason: 'the speech helper is not built (npm run mac:speech-helper:build)' }
  const sources = ['mac/BluetoothSyncHelper/Sources', 'ios/PoutineSpeechCore/Sources'].map((dir) => join(root, dir))
  const stale = !env.POUTINE_SPEECH_HELPER && statSync(path).mtimeMs < Math.max(...sources.map(newestMtimeMs))
  return { path, skipReason: stale ? 'the built speech helper is older than its Swift sources (npm run mac:speech-helper:build)' : '' }
}

/**
 * Prepares text recognition for the helper at `binary` (exit 0 when its page was read). A failure
 * only reports: the app's host prepares again before its first page. Resolves whether it succeeded.
 */
export async function prepareSpeechHelper(binary, { log = console.log } = {}) {
  const prepared = await runWithTimeout(binary, ['--prepare-recognition'], { timeoutMs: speechHelperPreparationTimeoutMs, label: 'speech helper --prepare-recognition', stdio: ['ignore', 'inherit', 'inherit'] })
  log(prepared.status === 0
    ? `[speech-helper] text recognition prepared in ${(prepared.durationMs / 1000).toFixed(1)} s`
    : `[speech-helper] warning: text recognition was not prepared (exit ${prepared.status ?? prepared.signal}); the app prepares it on the first page`)
  return prepared.status === 0
}
