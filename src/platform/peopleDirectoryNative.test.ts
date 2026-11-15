// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { nativePeopleDirectoryLookupRequest, peopleDirectoryResponseFromNative } from './peopleDirectoryNative'
import { parsePeopleDirectoryConfig } from '../domain/peopleDirectoryConfig'

const origin = 'https://directory.example.com'

describe('iOS PoutinePeopleDirectory mapping', () => {
  it('sends the config the web view read (the token stays native)', () => {
    const config = parsePeopleDirectoryConfig({
      enabled: true,
      urlTemplate: `${origin}/people?email={email}`,
      headers: { Accept: 'application/json' },
      auth: { header: 'X-Api-Token', scheme: '' },
      timeoutMs: 5000,
    }).config
    expect(nativePeopleDirectoryLookupRequest({ vaultKey: 'vault_work', vaultRoot: '/vault', email: 'casey@example.com', config })).toEqual({
      vaultKey: 'vault_work',
      urlTemplate: `${origin}/people?email={email}`,
      email: 'casey@example.com',
      headers: { Accept: 'application/json' },
      authHeader: 'X-Api-Token',
      authScheme: '',
      timeoutMs: 5000,
    })
  })

  it('parses the answer text, and reports malformed JSON like the Mac', () => {
    expect(peopleDirectoryResponseFromNative({ ok: true, status: 200, origin, bodyText: '{"name":"Casey"}' }))
      .toEqual({ ok: true, status: 200, origin, body: { name: 'Casey' } })
    expect(peopleDirectoryResponseFromNative({ ok: true, status: 200, origin, bodyText: '' }))
      .toEqual({ ok: true, status: 200, origin, body: null })
    expect(peopleDirectoryResponseFromNative({ ok: true, status: 200, origin, bodyText: '{"name":' }))
      .toEqual({ ok: false, reason: 'malformed-json', status: 200, origin })
  })

  it('passes failures through', () => {
    expect(peopleDirectoryResponseFromNative({ ok: false, reason: 'unauthorized', status: 401, origin }))
      .toEqual({ ok: false, reason: 'unauthorized', status: 401, origin })
    expect(peopleDirectoryResponseFromNative({ ok: false }))
      .toEqual({ ok: false, reason: 'network' })
  })
})
