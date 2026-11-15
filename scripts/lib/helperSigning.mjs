// Stable code-signing identity for the Mac helpers (LAN sync, speech).
//
// SwiftPM ad-hoc-signs binaries with a content-derived cdhash, so every rebuild
// has a new code identity and macOS TCC / keychain grants reset. Re-signing
// once at build time with the owner's certificate + a fixed identifier keeps a
// stable designated requirement. Local identity selection (first match):
//   1. $POUTINE_HELPER_SIGN_IDENTITY (a hash or "Developer ID Application: …")
//   2. first "Developer ID Application" identity
//   3. first "Apple Development" identity
// A release run (release: true) uses only POUTINE_HELPER_SIGN_IDENTITY. It does
// not read the keychain and does not pick the first identity (RL13). Local builds
// read the public identity listing (`security find-identity`); no keychain secrets.
import { execFileSync } from 'node:child_process'
import { codesignBin, securityBin } from './systemBins.mjs'

export function parseSigningIdentities(listing) {
  return [...listing.matchAll(/\)\s+([0-9A-F]{40})\s+"([^"]+)"/g)].map((match) => ({ hash: match[1], name: match[2] }))
}

export function pickSigningIdentity(rows, explicit = '', { release = false } = {}) {
  if (explicit.trim()) return { hash: explicit.trim(), name: explicit.trim() }
  if (release) return null
  return rows.find((row) => row.name.startsWith('Developer ID Application'))
    ?? rows.find((row) => row.name.startsWith('Apple Development'))
    ?? rows[0]
    ?? null
}

export function resolveSigningIdentity({ release = false, env = process.env, run = null } = {}) {
  const explicit = env.POUTINE_HELPER_SIGN_IDENTITY ?? ''
  if (release) return pickSigningIdentity([], explicit, { release: true })
  let listing = ''
  try {
    listing = (run ?? defaultIdentityListing)()
  } catch {
    listing = ''
  }
  return pickSigningIdentity(parseSigningIdentities(listing), explicit)
}

function defaultIdentityListing() {
  return execFileSync(securityBin, ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
}

/** Signs `binary` once with the stable identity; returns the Authority line or null when unsigned. */
export function signHelper(binary, identifier, { hardenedRuntime = false, release = false, log = console.log, env = process.env, run = null } = {}) {
  const identity = resolveSigningIdentity({ release, env, run })
  if (!identity) {
    const why = release
      ? 'POUTINE_RELEASE_BUILD requires POUTINE_HELPER_SIGN_IDENTITY and does not pick the first keychain identity'
      : 'No code-signing identity found'
    log(`[helper-sign] ${why} — ${binary} stays ad-hoc signed.`)
    return null
  }
  const args = ['--force', '--sign', identity.hash, '--identifier', identifier]
  if (hardenedRuntime) args.push('--options', 'runtime', '--timestamp=none')
  args.push(binary)
  execFileSync(codesignBin, args, { stdio: 'inherit' })
  try {
    const info = execFileSync(codesignBin, ['-dvv', binary], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return /Authority=(.+)/.exec(info)?.[1] ?? identity.name
  } catch {
    return identity.name
  }
}
