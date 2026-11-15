import { afterEach, describe, expect, it, vi } from 'vitest'
import contract from '../../shared/contracts/person/directory-url-policy.json' with { type: 'json' }
import {
  buildPeopleDirectoryUrl,
  defaultPeopleDirectoryConfig,
  parsePeopleDirectoryConfig,
  parsePeopleDirectoryConfigYaml,
  peopleDirectoryOrigin,
  serializePeopleDirectoryConfig,
} from './peopleDirectoryConfig'

describe('People directory URL policy (shared/contracts/person/directory-url-policy.json)', () => {
  for (const testCase of contract.cases) {
    it(`${testCase.template} + ${testCase.email}`, () => {
      const result = buildPeopleDirectoryUrl(testCase.template, testCase.email)
      if ('reason' in testCase) {
        expect(result).toEqual({ ok: false, reason: testCase.reason })
      } else {
        expect(result).toEqual({ ok: true, url: testCase.url, origin: testCase.origin })
      }
    })
  }

  it('reports the template origin without an email (the token is bound to it)', () => {
    expect(peopleDirectoryOrigin('https://directory.example.com/people?email={email}')).toBe('https://directory.example.com')
    expect(peopleDirectoryOrigin('http://directory.example.com/people?email={email}')).toBe('')
    expect(peopleDirectoryOrigin('')).toBe('')
  })
})

describe('parsePeopleDirectoryConfig', () => {
  it('fills defaults for a minimal config and keeps it disabled without a template', () => {
    const { config, errors } = parsePeopleDirectoryConfig({})
    expect(errors).toEqual([])
    expect(config).toEqual(defaultPeopleDirectoryConfig)
    expect(config.enabled).toBe(false)
    expect(config.method).toBe('GET')
    expect(config.auth).toEqual({ header: 'Authorization', scheme: 'Bearer' })
  })

  it('reads a full config and clamps the timeout and cache lifetime', () => {
    const { config, errors } = parsePeopleDirectoryConfig({
      enabled: true,
      urlTemplate: ' https://directory.example.com/people?email={email} ',
      method: 'get',
      headers: { Accept: 'application/json', 'X-Client': 'poutine' },
      auth: { header: 'X-Api-Key', scheme: '' },
      timeoutMs: 999_999,
      cacheMinutes: -5,
      mapping: { root: 'results[0]', firstName: 'name.first', lastName: 'name.last', phone: 'phones', unknownField: 'x', externalId: 7 },
    })
    expect(errors).toEqual([])
    expect(config).toMatchObject({
      enabled: true,
      urlTemplate: 'https://directory.example.com/people?email={email}',
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Client': 'poutine' },
      auth: { header: 'X-Api-Key', scheme: '' },
      timeoutMs: 30_000,
      cacheMinutes: 0,
      mapping: { root: 'results[0]', firstName: 'name.first', lastName: 'name.last', phone: 'phones' },
    })
  })

  it('refuses secrets in synced headers, bad header names and non-GET methods', () => {
    const { config, errors } = parsePeopleDirectoryConfig({
      urlTemplate: 'https://directory.example.com/people?email={email}',
      method: 'POST',
      headers: { Authorization: 'Bearer leaked', Cookie: 'a=b', 'Bad Header': 'x', Accept: 'application/json' },
      auth: { header: 'Bad Header' },
    })
    expect(config.method).toBe('GET')
    expect(config.headers).toEqual({ Accept: 'application/json' })
    expect(config.auth.header).toBe('Authorization')
    expect(errors).toEqual([
      'Only GET lookups are supported.',
      'The Authorization header is not stored in vault settings — save the token on this device instead.',
      'The Cookie header is not stored in vault settings — save the token on this device instead.',
      'Header name "Bad Header" is not valid.',
      'Token header name "Bad Header" is not valid.',
    ])
  })

  it('reports an invalid URL template but keeps the rest', () => {
    const { config, errors } = parsePeopleDirectoryConfig({ enabled: true, urlTemplate: 'http://directory.example.com/?e={email}' })
    expect(config.urlTemplate).toBe('http://directory.example.com/?e={email}')
    expect(errors).toEqual(['The URL must use https unless it points at this device or your local network.'])
  })
})

describe('people-directory.yaml round trip', () => {
  it('serializes and parses back to the same config', () => {
    const { config } = parsePeopleDirectoryConfig({
      enabled: true,
      urlTemplate: 'https://directory.example.com/people?email={email}',
      headers: { Accept: 'application/json' },
      mapping: { name: 'displayName', externalId: 'id' },
    })
    const yaml = serializePeopleDirectoryConfig(config)
    expect(yaml).toContain('format: poutine.people-directory.v1')
    expect(parsePeopleDirectoryConfigYaml(yaml)).toEqual({ config, errors: [] })
  })

  it('treats a missing or empty file as the default (disabled) config', () => {
    expect(parsePeopleDirectoryConfigYaml('')).toEqual({ config: defaultPeopleDirectoryConfig, errors: [] })
  })

  it('refuses a different format instead of misreading it', () => {
    const result = parsePeopleDirectoryConfigYaml('format: poutine.people-directory.v9\nenabled: true\n')
    expect(result.config.enabled).toBe(false)
    expect(result.errors).toEqual(['Unsupported people directory settings format.'])
  })
})

describe('People directory on iOS names https for a plain-http host', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('rejects a LAN http template with the https message', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const { errors } = parsePeopleDirectoryConfig({ enabled: true, urlTemplate: 'http://directory.local/?e={email}' })
    expect(errors.join(' ')).toContain('https://')
  })
})
