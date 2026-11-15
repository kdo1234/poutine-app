import { execFileSync } from 'node:child_process'
import { securityBin } from './systemBins.mjs'

/**
 * The code-signing identity for Poutine's helper binaries (first match):
 *   1. the explicit override (an identity hash or full name)
 *   2. the first "Developer ID Application" identity
 *   3. the first "Apple Development" identity
 * Returns null when none is installed (callers stay ad-hoc and warn). Only
 * lists identities; never reads keychain secrets.
 */
export function resolveCodesignIdentity(explicit) {
  if (explicit?.trim()) return { hash: explicit.trim(), name: explicit.trim() }
  let listing = ''
  try {
    listing = execFileSync(securityBin, ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    // best-effort: a codesign identity lookup that fails means there is no identity
    return null
  }
  const rows = [...listing.matchAll(/\)\s+([0-9A-F]{40})\s+"([^"]+)"/g)].map((match) => ({ hash: match[1], name: match[2] }))
  return rows.find((row) => row.name.startsWith('Developer ID Application'))
    ?? rows.find((row) => row.name.startsWith('Apple Development'))
    ?? rows[0]
    ?? null
}
