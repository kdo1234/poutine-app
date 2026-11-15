import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import npmSourceTestLock from '../../components/locks/npm-source-test.lock.json' with { type: 'json' }
import sandboxRuntimeLock from '../../sandbox/runtime-lock.json' with { type: 'json' }
import { createSecretDestinations } from '../secretDestinations'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { memorySecretStore } from '../testFixtures/memorySecretStore'
import { componentSourceSecretName, readComponentSources } from './componentSources'
import { sourceSaveRequest } from './componentsIpc'
import type { PythonRuntimeLock } from './pythonRuntime'
import { createSourceSettings, sourceTestArtifact } from './sourceSettings'
import { useTempDirs } from '../../src/test/tempDirs'
import { at } from '../../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const body = Buffer.from('a small pinned artifact')
const lock = sandboxRuntimeLock as PythonRuntimeLock

describe('Settings -> Components -> Download sources', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let other: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let root = ''
  let store = memorySecretStore()

  function settings(overrides: Partial<Parameters<typeof createSourceSettings>[0]> = {}) {
    return createSourceSettings({
      root: () => root,
      secrets: () => ({ store, destinations: createSecretDestinations({ store, confirm: async () => true }) }),
      lock,
      arch: 'arm64',
      fetchImpl: guardedFetch,
      ollamaModels: () => "Ollama models: Ollama has no download-source setting of its own. They download from Ollama's registry.",
      testArtifact: (ecosystem) => ({
        name: 'probe.bin',
        url: async (sources) => `${sources[ecosystem] ?? 'https://huggingface.co'}/probe.bin`,
        digest: { algorithm: 'sha256', hex: createHash('sha256').update(body).digest('hex') },
        size: body.length,
      }),
      ...overrides,
    })
  }

  beforeAll(async () => {
    other = await startComponentFixtureServer({ '/blob/probe.bin': { body } })
    server = await startComponentFixtureServer({
      '/good/probe.bin': { body },
      '/bad/probe.bin': { body: Buffer.from('other bytes, same length!') },
      // An Artifactory remote answering with a signed storage URL on another host.
      '/redirect/probe.bin': { redirect: `${other.origin}/blob/probe.bin` },
    })
  })
  beforeEach(() => {
    root = temp.make('poutine-source-settings-')
    store = memorySecretStore()
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  afterAll(async () => {
    await server.close()
    await other.close()
  })

  it('lists the five sources on Default, with what each Test source downloads', async () => {
    const status = await settings({ testArtifact: sourceTestArtifact, ollamaModels: () => 'line' }).status()
    expect(status.rows.map((row) => [row.ecosystem, row.url, row.token])).toEqual([
      ['npm', null, { saved: false }],
      ['pypi', null, { saved: false }],
      ['huggingface', null, { saved: false }],
      ['generic', null, { saved: false }],
    ])
    expect(status.rows.find((row) => row.ecosystem === 'npm')?.testArtifact).toBe('isexe 2.0.0')
    expect(status.rows.find((row) => row.ecosystem === 'huggingface')?.testArtifact).toMatch(/\.json \(\d+ bytes?\)$/)
    expect(status.rows.find((row) => row.ecosystem === 'pypi')?.testArtifact).toMatch(/\.whl \(\d+ KB\)$/)
    expect(status.ollamaModels).toBe('line')
  })

  it('saves a custom URL with its token bound to that origin, and drops the token when the URL moves or goes back to Default', async () => {
    const sources = settings()
    const name = componentSourceSecretName('huggingface')
    expect(await sources.save({ ecosystem: 'huggingface', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote/', token: 'tok-1' })).toEqual({ ok: true })
    expect(readComponentSources(root)).toEqual({ huggingface: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote' })
    expect((await sources.status()).rows.find((row) => row.ecosystem === 'huggingface')?.token).toEqual({ saved: true, origin: 'https://acme.jfrog.io' })
    // Same origin, token left as is: kept.
    await sources.save({ ecosystem: 'huggingface', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-other' })
    expect(await store.get(name)).toBe('tok-1')
    // Another host: the token was not entered for it, so it is cleared.
    await sources.save({ ecosystem: 'huggingface', url: 'https://mirror.example/hf' })
    expect(await store.get(name)).toBeNull()
    await sources.save({ ecosystem: 'huggingface', url: 'https://mirror.example/hf', token: 'tok-2' })
    await sources.save({ ecosystem: 'huggingface', url: null })
    expect(await store.get(name)).toBeNull()
    expect(readComponentSources(root)).toEqual({})
  })

  it('refuses a bad URL', async () => {
    const sources = settings()
    expect(await sources.save({ ecosystem: 'pypi', url: 'http://mirror.example/simple' })).toMatchObject({ ok: false, reason: 'https' })
    expect(await sources.save({ ecosystem: 'pypi', url: 'https://user:pw@mirror.example/simple' })).toMatchObject({ ok: false, reason: 'credentials' })
    // An unreadable sources.json refuses a save and stays as it is (the other rows are not reset); once fixed, the save works.
    writeFileSync(join(root, 'sources.json'), '{ broken')
    expect((await sources.status()).error).toMatch(/not valid JSON/)
    expect(await sources.save({ ecosystem: 'npm', url: 'https://acme.jfrog.io/artifactory/api/npm/npm-remote' })).toMatchObject({ ok: false, reason: 'invalid-json' })
    expect(readFileSync(join(root, 'sources.json'), 'utf8')).toBe('{ broken')
    writeFileSync(join(root, 'sources.json'), '{}')
    expect(await sources.save({ ecosystem: 'npm', url: 'https://acme.jfrog.io/artifactory/api/npm/npm-remote' })).toEqual({ ok: true })
    expect(readComponentSources(root)).toEqual({ npm: 'https://acme.jfrog.io/artifactory/api/npm/npm-remote' })
  })

  it('tests a source by downloading the pinned artifact and checking it, with the token only on the mirror itself', async () => {
    const sources = settings()
    await sources.save({ ecosystem: 'huggingface', url: `${server.origin}/good`, token: 'tok-1' })
    expect(await sources.test('huggingface')).toEqual({ ok: true, host: new URL(server.origin).host, message: 'Downloaded probe.bin and its checksum matches.' })
    expect(server.requests.at(-1)?.headers.authorization).toBe('Bearer tok-1')

    await sources.save({ ecosystem: 'huggingface', url: `${server.origin}/bad` })
    expect(await sources.test('huggingface')).toMatchObject({ ok: false, message: expect.stringMatching(/doesn't match the pinned checksum/) })

    await sources.save({ ecosystem: 'huggingface', url: `${server.origin}/redirect`, token: 'tok-1' })
    expect(await sources.test('huggingface')).toMatchObject({ ok: true, host: new URL(server.origin).host })
    expect(other.requests.at(-1)?.headers.authorization).toBeUndefined()
    // Nothing of a test stays behind.
    expect(readdirSync(root).filter((entry) => entry.startsWith('.staging-'))).toEqual([])
  })

  it('pins the npm test tarball to package-lock.json and picks the smallest pinned file of each lock', () => {
    const lockfile = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version: string; integrity: string }> }
    const entry = at(lockfile.packages, `node_modules/${npmSourceTestLock.name}`)
    expect(entry.version).toBe(npmSourceTestLock.version)
    expect(Buffer.from(entry.integrity.replace(/^sha512-/u, ''), 'base64').toString('hex')).toBe(npmSourceTestLock.sha512)
    expect(sourceTestArtifact('generic', lock, 'arm64')?.size).toBe(lock.python.artifacts.arm64?.size)
    expect(sourceTestArtifact('pypi', lock, null)).toBeNull()
  })

  it('accepts only well-formed save requests over IPC', () => {
    expect(sourceSaveRequest({ ecosystem: 'huggingface', url: 'https://x.example/hf', token: 't' })).toEqual({ ecosystem: 'huggingface', url: 'https://x.example/hf', token: 't' })
    expect(sourceSaveRequest({ ecosystem: 'huggingface', url: null })).toEqual({ ecosystem: 'huggingface', url: null })
    expect(sourceSaveRequest({ ecosystem: 'maven', url: null })).toBeNull()
    expect(sourceSaveRequest({ ecosystem: 'npm', url: 7 })).toBeNull()
    expect(sourceSaveRequest(null)).toBeNull()
  })
})
