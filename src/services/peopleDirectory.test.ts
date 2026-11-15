import { describe, expect, it, vi } from 'vitest'
import { createPeopleDirectoryClient, loadPeopleDirectoryConfig, savePeopleDirectoryConfig } from './peopleDirectory'
import { parsePeopleDirectoryConfig, type PeopleDirectoryConfig } from '../domain/peopleDirectoryConfig'
import type { PeopleDirectoryLookupRequest, PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'
import { deferred } from '../test/recordFixtures'
import { reportOsReachability, resetReachabilityForTests } from '../domain/networkReachability'

const origin = 'https://directory.example.com'
const config: PeopleDirectoryConfig = parsePeopleDirectoryConfig({
  enabled: true,
  urlTemplate: `${origin}/people?email={email}`,
  cacheMinutes: 10,
  mapping: { root: 'results[0]', name: 'name', externalId: 'id' },
}).config



function harness(options: { consented?: boolean; answer?: (request: PeopleDirectoryLookupRequest) => PeopleDirectoryLookupResponse | Promise<PeopleDirectoryLookupResponse> } = {}) {
  let now = 1_000_000
  const transport = vi.fn(async (request: PeopleDirectoryLookupRequest): Promise<PeopleDirectoryLookupResponse> =>
    options.answer ? options.answer(request) : { ok: true, status: 200, origin, body: { results: [{ name: 'Casey Morgan', id: 'u-1' }] } })
  const consented = vi.fn(async () => options.consented ?? true)
  const client = createPeopleDirectoryClient({ transport, consented, now: () => now })
  const lookup = (email: string, overrides: Partial<PeopleDirectoryConfig> = {}) =>
    client.lookup({ vaultKey: 'vault_work', vaultRoot: '/vaults/work', email, config: { ...config, ...overrides } })
  return { client, transport, consented, lookup, advance: (ms: number) => { now += ms } }
}

describe('people directory lookup client', () => {
  it('maps a found person', async () => {
    const { lookup, transport } = harness()
    await expect(lookup(' Casey.Morgan@Example.com ')).resolves.toEqual({
      kind: 'found',
      origin,
      fields: { firstName: 'Casey', lastName: 'Morgan', externalId: 'u-1' },
      mappingErrors: [],
    })
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ email: 'casey.morgan@example.com', vaultKey: 'vault_work', vaultRoot: '/vaults/work' }))
  })

  it('caches per email for the configured lifetime', async () => {
    const { lookup, transport, advance } = harness()
    await lookup('casey.morgan@example.com')
    await lookup('CASEY.MORGAN@example.com')
    expect(transport).toHaveBeenCalledTimes(1)
    advance(10 * 60_000 + 1)
    await lookup('casey.morgan@example.com')
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('does not cache when the lifetime is 0, and a config change is a different cache entry', async () => {
    const { lookup, transport } = harness()
    await lookup('casey.morgan@example.com', { cacheMinutes: 0 })
    await lookup('casey.morgan@example.com', { cacheMinutes: 0 })
    expect(transport).toHaveBeenCalledTimes(2)
    await lookup('casey.morgan@example.com')
    await lookup('casey.morgan@example.com', { mapping: { name: 'fullName' } })
    expect(transport).toHaveBeenCalledTimes(4)
  })

  it('keeps one request in flight per email', async () => {
    const gate = deferred<PeopleDirectoryLookupResponse>()
    const { lookup, transport } = harness({ answer: () => gate.promise })
    const first = lookup('casey.morgan@example.com')
    const second = lookup('casey.morgan@example.com')
    const other = lookup('taylor@example.com')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(transport).toHaveBeenCalledTimes(2)
    gate.resolve({ ok: true, status: 200, origin, body: { results: [{ name: 'Casey' }] } })
    const [a, b] = await Promise.all([first, second, other])
    expect(a).toEqual(b)
  })

  it('caches "no match" but never a failure', async () => {
    const answers: PeopleDirectoryLookupResponse[] = [
      { ok: false, reason: 'not-found', status: 404, origin },
      { ok: false, reason: 'timeout', origin },
      { ok: true, status: 200, origin, body: { results: [] } },
    ]
    const { lookup, transport } = harness({ answer: () => answers.shift()! })
    await expect(lookup('nobody@example.com')).resolves.toEqual({ kind: 'not-found', origin })
    await expect(lookup('nobody@example.com')).resolves.toEqual({ kind: 'not-found', origin })
    expect(transport).toHaveBeenCalledTimes(1)
    await expect(lookup('slow@example.com')).resolves.toMatchObject({ kind: 'failed', reason: 'timeout', message: 'directory.example.com did not answer within 8 seconds.' })
    await expect(lookup('slow@example.com')).resolves.toEqual({ kind: 'not-found', origin })
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it('refuses before any request when consent is missing, the email is invalid or lookups are off', async () => {
    const { lookup, transport } = harness({ consented: false })
    await expect(lookup('casey.morgan@example.com')).resolves.toMatchObject({ kind: 'failed', reason: 'consent-required', origin })
    await expect(lookup('not an email')).resolves.toMatchObject({ kind: 'failed', reason: 'invalid-email' })
    await expect(lookup('casey.morgan@example.com', { enabled: false })).resolves.toMatchObject({ kind: 'failed', reason: 'disabled' })
    await expect(lookup('casey.morgan@example.com', { urlTemplate: '' })).resolves.toMatchObject({ kind: 'failed', reason: 'not-configured' })
    await expect(lookup('casey.morgan@example.com', { urlTemplate: 'http://directory.example.com/?e={email}' })).resolves.toMatchObject({ kind: 'failed', reason: 'invalid-config' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('reports a transport that throws as a network failure', async () => {
    const { lookup } = harness({ answer: () => { throw new Error('bridge gone') } })
    await expect(lookup('casey.morgan@example.com')).resolves.toMatchObject({ kind: 'failed', reason: 'network' })
  })

  it('reports lookups as unavailable without a transport', async () => {
    const client = createPeopleDirectoryClient({ transport: null, consented: async () => true })
    await expect(client.lookup({ vaultKey: 'v', vaultRoot: '/v', email: 'casey.morgan@example.com', config })).resolves.toMatchObject({ kind: 'failed', reason: 'unavailable' })
  })
})

describe('people directory settings file (STORE-4, READ-2)', () => {
  function installFiles(initial: Record<string, string>, readError?: string) {
    const files = new Map(Object.entries(initial))
    const writeFile = vi.fn(async (path: string, content: string) => { files.set(path, content); return { ok: true as const } })
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async (path: string) => {
          if (readError) throw new Error(readError)
          const text = files.get(path)
          if (text === undefined) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
          return text
        }),
        writeFile,
      },
    })
    return { files, writeFile }
  }
  const path = '/vault/settings/people-directory.yaml'

  it('a save keeps keys this build does not know', async () => {
    const { files } = installFiles({ [path]: 'format: poutine.people-directory.v1\nenabled: false\nurlTemplate: ""\nfutureOption: kept\nmapping:\n  firstName: given\n  futureField: x\n' })
    const { config } = await loadPeopleDirectoryConfig('/vault')
    await savePeopleDirectoryConfig('/vault', { ...config, enabled: true })
    const saved = files.get(path) ?? ''
    expect(saved).toContain('enabled: true')
    expect(saved).toContain('futureOption: kept')
    expect(saved).toContain('futureField: x')
    Reflect.deleteProperty(window, 'poutine')
  })

  it('never saves over a file in another format, or one it cannot read', async () => {
    const other = installFiles({ [path]: 'format: poutine.people-directory.v2\nurlTemplate: https://x\n' })
    const loaded = await loadPeopleDirectoryConfig('/vault')
    expect(loaded.blocked).toBe(true)
    await expect(savePeopleDirectoryConfig('/vault', loaded.config)).rejects.toThrow(/not overwritten/)
    expect(other.writeFile).not.toHaveBeenCalled()

    const locked = installFiles({}, 'EACCES: permission denied')
    expect((await loadPeopleDirectoryConfig('/vault')).blocked).toBe(true)
    await expect(savePeopleDirectoryConfig('/vault', loaded.config)).rejects.toThrow(/could not be read/)
    expect(locked.writeFile).not.toHaveBeenCalled()
    Reflect.deleteProperty(window, 'poutine')
  })

  it('offline: no request goes out, and one request runs when the connection comes back', async () => {
    reportOsReachability('offline')
    const { lookup, transport } = harness()
    const first = lookup('casey.morgan@example.com')
    const second = lookup('casey.morgan@example.com')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(transport).not.toHaveBeenCalled()
    reportOsReachability('online')
    await expect(first).resolves.toMatchObject({ kind: 'found' })
    await second
    expect(transport).toHaveBeenCalledTimes(1)
    resetReachabilityForTests()
  })
})
