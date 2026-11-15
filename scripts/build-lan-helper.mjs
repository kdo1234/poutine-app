#!/usr/bin/env node
// Build the macOS LAN sync helper AND code-sign it with a STABLE identity.
//
// SwiftPM ad-hoc-signs the binary with a content-derived cdhash, so every rebuild
// produces a different code identity. macOS keys keychain-item ACLs (and TCC) on that
// identity, so an ad-hoc helper re-prompts for every keychain item (5 of them) on each
// rebuild, and any "Always Allow" never sticks. Re-signing with a stable Apple
// Development / Developer ID cert + a fixed identifier gives a stable designated
// requirement, so the grants persist across rebuilds.
//
// Identity selection (first match):
//   1. $POUTINE_HELPER_SIGN_IDENTITY (a hash or "Apple Development: …" string)
//   2. first "Developer ID Application" identity
//   3. first "Apple Development" identity
// If none is found, the build still succeeds but stays ad-hoc (with a warning).

import { execFileSync } from 'node:child_process'
import { codesignBin, securityBin } from './lib/systemBins.mjs'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SWIFT_HELPER_IDENTIFIERS } from './mac-sign.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = join(root, 'mac', 'BluetoothSyncHelper')
const HELPER_IDENTIFIER = SWIFT_HELPER_IDENTIFIERS.PoutineLanSyncHelper

const release = process.argv.includes('--release')
const config = release ? 'release' : 'debug'

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts })
}

console.log(`[lan-helper] swift build (${config})…`)
run('swift', ['build', '--package-path', packagePath, '-c', config, '--product', 'PoutineLanSyncHelper'])

const binary = join(packagePath, '.build', config, 'PoutineLanSyncHelper')
if (!existsSync(binary)) {
  console.error(`[lan-helper] expected binary not found at ${binary}`)
  process.exit(1)
}

function resolveSigningIdentity() {
  const explicit = process.env.POUTINE_HELPER_SIGN_IDENTITY?.trim()
  if (explicit) return explicit
  let listing = ''
  try {
    listing = execFileSync(securityBin, ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
  } catch {
    // best-effort: a codesign identity lookup that fails means there is no identity
    return null
  }
  // Lines look like:  1) <40-hex-hash> "Apple Development: Name (TEAMID)"
  const rows = [...listing.matchAll(/\)\s+([0-9A-F]{40})\s+"([^"]+)"/g)].map((m) => ({ hash: m[1], name: m[2] }))
  return (
    rows.find((r) => r.name.startsWith('Developer ID Application'))
    ?? rows.find((r) => r.name.startsWith('Apple Development'))
    ?? rows[0]
  )?.hash ?? null
}

const identity = resolveSigningIdentity()
if (!identity) {
  console.warn('[lan-helper] No code-signing identity found — leaving the helper AD-HOC signed.')
  console.warn('[lan-helper] keychain/Local-Network grants will reset on each rebuild.')
  console.warn('[lan-helper] Set $POUTINE_HELPER_SIGN_IDENTITY or install an Apple Development cert for a stable identity.')
  process.exit(0)
}

console.log(`[lan-helper] codesign with stable identity ${identity} (identifier ${HELPER_IDENTIFIER})…`)
run('/usr/bin/codesign', ['--force', '--sign', identity, '--identifier', HELPER_IDENTIFIER, binary])
// Print the resulting authority so it's obvious the signature is no longer ad-hoc.
try {
  const info = execFileSync(codesignBin, ['-dvv', binary], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const authority = /Authority=(.+)/.exec(info)?.[1] ?? '(unknown)'
  console.log(`[lan-helper] signed — Authority=${authority}`)
} catch {
  // best-effort: the codesign verification print is optional
}
