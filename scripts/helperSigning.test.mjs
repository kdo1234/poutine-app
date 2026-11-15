import { splitLines } from './lib/splitLines.mjs'
import { describe, expect, it } from 'vitest'
import { parseSigningIdentities, pickSigningIdentity, resolveSigningIdentity, signHelper } from './lib/helperSigning.mjs'

const listing = `  1) ${'A'.repeat(40)} "Apple Development: Owner (TEAM)"
  2) ${'B'.repeat(40)} "Developer ID Application: Owner (TEAM)"
     2 valid identities found`

describe('helper signing identity (E2)', () => {
  it('prefers the Developer ID Application identity', () => {
    expect(pickSigningIdentity(parseSigningIdentities(listing))).toEqual({ hash: 'B'.repeat(40), name: 'Developer ID Application: Owner (TEAM)' })
  })

  it('falls back to Apple Development, then nothing', () => {
    expect(pickSigningIdentity(parseSigningIdentities(splitLines(listing)[0]))?.name).toBe('Apple Development: Owner (TEAM)')
    expect(pickSigningIdentity([])).toBeNull()
  })

  it('honours an explicit identity', () => {
    expect(pickSigningIdentity(parseSigningIdentities(listing), 'Developer ID Application: Other')).toEqual({ hash: 'Developer ID Application: Other', name: 'Developer ID Application: Other' })
  })

  it('uses only POUTINE_HELPER_SIGN_IDENTITY for a release build (RL13)', () => {
    const rows = parseSigningIdentities(listing)
    expect(pickSigningIdentity(rows, '', { release: true })).toBeNull()
    expect(pickSigningIdentity(rows, 'ABC', { release: true })).toEqual({ hash: 'ABC', name: 'ABC' })
    let called = false
    const run = () => {
      called = true
      return listing
    }
    expect(resolveSigningIdentity({ release: true, env: {}, run })).toBeNull()
    expect(resolveSigningIdentity({ release: true, env: { POUTINE_HELPER_SIGN_IDENTITY: 'ABC' }, run })?.hash).toBe('ABC')
    expect(called).toBe(false)
    const lines = []
    expect(signHelper('/tmp/PoutineSpeechHelper', 'app.poutine.speech-helper', { release: true, env: {}, log: (line) => lines.push(line) })).toBeNull()
    expect(lines.join('\n')).toContain('POUTINE_RELEASE_BUILD requires POUTINE_HELPER_SIGN_IDENTITY')
  })
})
