// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  browserHistoryConsented,
  consentKinds,
  consentSettingKeys,
  consentWords,
  peopleDirectoryConsentMap,
  peopleDirectoryConsentedOrigins,
  peopleDirectoryConsentSettings,
  remoteEmbeddingConsentHost,
} from './consents'

describe('consent owner (R21)', () => {
  it('stores every kind under its own device-local key and words it once', () => {
    expect(Object.keys(consentSettingKeys).sort()).toEqual([...consentKinds].sort())
    expect(new Set(Object.values(consentSettingKeys)).size).toBe(consentKinds.length)
    expect(Object.keys(consentWords).sort()).toEqual([...consentKinds].sort())
  })

  it.each([
    [null, false], [{}, false], [{ browserHistoryToolConsent: false }, false], [{ browserHistoryToolConsent: 'true' }, false], [{ browserHistoryToolConsent: true }, true],
  ])('browser history is consented only for an explicit true: %j', (settings, expected) => {
    expect(browserHistoryConsented(settings)).toBe(expected)
  })

  it.each([
    ['mac-studio.local:11434', 'mac-studio.local:11434'], [' box:1 ', 'box:1'], [true, null], ['', null], [undefined, null],
  ])('the remote embedding consent names a host, never the old boolean: %j', (value, expected) => {
    expect(remoteEmbeddingConsentHost({ remoteEmbeddingConsentHost: value })).toBe(expected)
  })

  it('reads people directory origins per vault and drops anything that is not an origin string', () => {
    const settings = { peopleDirectoryConsentByVault: { work: ['https://dir.example', 7], home: 'https://x', other: ['https://o'] } }
    expect(peopleDirectoryConsentedOrigins(settings, 'work')).toEqual(['https://dir.example'])
    expect(peopleDirectoryConsentedOrigins(settings, 'home')).toEqual([])
    expect(peopleDirectoryConsentedOrigins(settings, 'missing')).toEqual([])
    expect(peopleDirectoryConsentMap({ peopleDirectoryConsentByVault: ['x'] })).toEqual({})
    expect(peopleDirectoryConsentMap(null)).toEqual({})
  })

  it('a profile seed records people-directory consent through the owner', () => {
    const settings = peopleDirectoryConsentSettings('vault_e2e', ['https://dir.example'])
    expect(peopleDirectoryConsentedOrigins(settings, 'vault_e2e')).toEqual(['https://dir.example'])
    expect(peopleDirectoryConsentedOrigins(settings, 'other')).toEqual([])
  })

  it('asks for a people directory consent naming the host', () => {
    const prompt = consentWords['people-directory'].prompt('dir.example')
    expect(prompt.title).toBe('Send email addresses to dir.example?')
    expect(prompt.message).toContain('sends that address to dir.example')
    expect(prompt.confirmTitle).toBe('Allow lookups')
  })
})
