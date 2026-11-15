#!/usr/bin/env node
// Builds mac/SandboxHelper (PoutineSandboxHelper, the Seatbelt launcher for
// sandboxed agents — docs/sandboxed-agents-design.md D2) and signs it with the
// the Developer ID (hardened runtime, stable identifier), falling back to
// Apple Development, then ad-hoc with a warning.
//
//   node scripts/build-sandbox-helper.mjs [--debug] [--quiet] [--if-changed]
//
// --if-changed skips the build (swift build + codesign take ~17 s even with nothing to compile) when the
// binary exists and a hash of the helper sources, Package.swift, this script, the signing helper and the
// signing identity choice equals the one stamped after the last build. The sandbox tests use it.
import { execFileSync } from 'node:child_process'
import { codesignBin, swiftBin } from './lib/systemBins.mjs'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveCodesignIdentity } from './lib/codesignIdentity.mjs'
import { isUpToDate, sandboxHelperHash, writeStamp } from './dev/inputsStamp.mjs'
import { SWIFT_HELPER_IDENTIFIERS } from './mac-sign.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = join(root, 'mac', 'SandboxHelper')
const identifier = SWIFT_HELPER_IDENTIFIERS.PoutineSandboxHelper
const config = process.argv.includes('--debug') ? 'debug' : 'release'
const quiet = process.argv.includes('--quiet')
const stdio = quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit'

const builtBinary = join(packagePath, '.build', config, 'PoutineSandboxHelper')
const stamp = `${builtBinary}.inputs`
const hashNow = process.argv.includes('--if-changed')
  ? sandboxHelperHash(root, config)
  : null
if (hashNow && isUpToDate(builtBinary, stamp, hashNow)) process.exit(0)

execFileSync(swiftBin, ['build', '--package-path', packagePath, '-c', config, '--product', 'PoutineSandboxHelper'], { stdio })
const binary = join(packagePath, '.build', config, 'PoutineSandboxHelper')
if (!existsSync(binary)) {
  console.error(`[sandbox-helper] expected binary not found at ${binary}`)
  process.exit(1)
}

const identity = resolveCodesignIdentity(process.env.POUTINE_HELPER_SIGN_IDENTITY)
if (!identity) {
  console.warn('[sandbox-helper] No code-signing identity found — the helper stays ad-hoc signed.')
  if (hashNow) writeStamp(stamp, hashNow)
  process.exit(0)
}
execFileSync(codesignBin, ['--force', '--options', 'runtime', '--timestamp=none', '--identifier', identifier, '--sign', identity.hash, binary], { stdio })
if (!quiet) console.log(`[sandbox-helper] signed ${binary} with ${identity.name}`)
if (hashNow) writeStamp(stamp, hashNow)
