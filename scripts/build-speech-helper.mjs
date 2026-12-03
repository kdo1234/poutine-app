#!/usr/bin/env node
// Build the long-running Mac speech helper (E2) and sign it ONCE with the
// owner's stable identity (Developer ID Application when installed, else Apple
// Development) — the app never re-bundles or codesigns it per call.
import { execFileSync } from 'node:child_process'
import { swiftBin } from './lib/systemBins.mjs'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { signHelper } from './lib/helperSigning.mjs'
import { prepareSpeechHelper } from './lib/speechHelperPreparation.mjs'
import { SWIFT_HELPER_IDENTIFIERS } from './mac-sign.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = join(root, 'mac', 'BluetoothSyncHelper')
const config = process.argv.includes('--debug') ? 'debug' : 'release'

console.log(`[speech-helper] swift build (${config})…`)
execFileSync(swiftBin, ['build', '--package-path', packagePath, '-c', config, '--product', 'PoutineSpeechHelper'], { stdio: 'inherit' })
const binary = join(packagePath, '.build', config, 'PoutineSpeechHelper')
if (!existsSync(binary)) {
  console.error(`[speech-helper] expected binary not found at ${binary}`)
  process.exit(1)
}
const release = process.env.POUTINE_RELEASE_BUILD === '1'
const authority = signHelper(binary, SWIFT_HELPER_IDENTIFIERS.PoutineSpeechHelper, { hardenedRuntime: true, release })
if (release && !authority) {
  console.error('[speech-helper] POUTINE_RELEASE_BUILD requires POUTINE_HELPER_SIGN_IDENTITY (RL13).')
  process.exit(1)
}
console.log(authority ? `[speech-helper] signed — Authority=${authority}` : '[speech-helper] left ad-hoc signed')

// macOS compiles Vision's text models for the helper's signing on its first page: 35-55 s measured
// on a loaded Mac, against about 0.3 s once compiled. A local build pays it here, so the app starts
// from a prepared helper (the real-Vision test prepares again before its run, as the compiled models
// do not always last; scripts/lib/speechHelperPreparation.mjs). A release build skips it: the build
// machine's cache does not travel, and the app's host prepares a new binary itself
// (SpeechHelperHost.prepareRecognition). A failed preparation only warns: the host prepares again.
if (!release) await prepareSpeechHelper(binary)
