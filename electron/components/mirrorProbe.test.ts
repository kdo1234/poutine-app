import { execFile } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { validateOnDeviceModelCatalog } from '../../src/domain/onDeviceModels'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { sourceTokenAuth } from './componentSources'
import { ComponentError } from './componentErrors'
import { formatProbeLine, probeMirror, probeSummary } from './mirrorProbe'
import { useTempDirs } from '../../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const revision = 'd'.repeat(40)
const mirrorPath = '/artifactory/api/huggingfaceml/hf-remote'
const file = (name: string, size: number) => ({ name, sha256: 'e'.repeat(64), size, role: 'model' })
const tag = (id: string, repo: string, files: unknown[]) => ({ id, kind: 'llm', runtime: 'ollama', engine: 'ollama', label: id, platforms: ['mac'], ollamaDigest: `sha256:${'b'.repeat(64)}`, huggingFace: { repo, revision, why: 'fixture', quant: 'Q4_K_M', files } })
const rawCatalog = {
  models: [
    tag('served:1b', 'org/served-GGUF', [file('m-Q4_K_M.gguf', 40), { ...file('mmproj.gguf', 7), role: 'projector' }]),
    tag('resized:1b', 'org/resized-GGUF', [file('m-Q4_K_M.gguf', 40)]),
    tag('absent:1b', 'org/absent-GGUF', [file('m-Q4_K_M.gguf', 40)]),
    tag('private:1b', 'org/private-GGUF', [file('m-Q4_K_M.gguf', 40)]),
    { id: 'apple', kind: 'speech', runtime: 'system', engine: 'apple', label: 'Apple', platforms: ['mac'] },
  ],
}
const resolved = (repo: string, name: string) => `${mirrorPath}/${repo}/resolve/${revision}/${name}`

describe('the Hugging Face mirror probe (npm run mirror:probe)', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let dir = ''

  beforeAll(async () => {
    dir = temp.make('poutine-mirror-probe-')
    server = await startComponentFixtureServer({
      [resolved('org/served-GGUF', 'm-Q4_K_M.gguf')]: { body: Buffer.alloc(40) },
      [resolved('org/served-GGUF', 'mmproj.gguf')]: { body: Buffer.alloc(7) },
      [resolved('org/resized-GGUF', 'm-Q4_K_M.gguf')]: { body: Buffer.alloc(39) },
      [resolved('org/private-GGUF', 'm-Q4_K_M.gguf')]: { body: 'no', status: 403 },
    })
  })
  afterAll(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('asks for every pinned file with HEAD only and reports OK, mismatch, missing and auth per tag', async () => {
    const auth = sourceTokenAuth(`${server.origin}${mirrorPath}`, 'reader:tok-1')
    const lines = await probeMirror({ sources: { huggingface: `${server.origin}${mirrorPath}` }, catalog: validateOnDeviceModelCatalog(rawCatalog), fetchImpl: guardedFetch, auth, allowCacheFill: true })
    expect(lines.map((line) => [line.tag, line.status])).toEqual([['served:1b', 'OK'], ['resized:1b', 'mismatch'], ['absent:1b', 'missing'], ['private:1b', 'auth']])
    expect(lines.map(formatProbeLine)).toEqual([
      'OK       served:1b: 2 files from org/served-GGUF served, 1 MB',
      'mismatch resized:1b: m-Q4_K_M.gguf: the mirror reports 39 bytes, the pin 40',
      'missing  absent:1b: m-Q4_K_M.gguf: HTTP 404',
      'auth     private:1b: m-Q4_K_M.gguf: HTTP 403 (the mirror wants a token, or this token may not read it)',
    ])
    expect(probeSummary(lines)).toEqual({ text: '1 OK, 1 missing, 1 mismatch, 1 auth', passed: false })
    expect(new Set(server.requests.map((request) => request.method))).toEqual(new Set(['HEAD']))
    expect(new Set(server.requests.map((request) => request.headers.authorization))).toEqual(new Set([auth.authorization]))
    server.requests.length = 0
  })

  it('the script reads --sources, --catalog and the token from the environment, prints one line per tag and exits 0 when all pass', async () => {
    const sourcesFile = join(dir, 'sources.json')
    const catalogFile = join(dir, 'catalog.json')
    writeFileSync(sourcesFile, JSON.stringify({ huggingface: `${server.origin}${mirrorPath}` }))
    writeFileSync(catalogFile, JSON.stringify({ models: [rawCatalog.models[0]] }))
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', './scripts/lib/tsImportHooks.mjs', 'scripts/mirror-probe.mjs', '--sources', sourcesFile, '--catalog', catalogFile, '--allow-cache-fill'], {
      env: { PATH: process.env.PATH ?? '', HOME: dir, POUTINE_HUGGINGFACE_SOURCE_TOKEN: 'tok-2' },
    })
    expect(stdout.trim().split('\n')).toEqual([
      `Probing the Hugging Face source ${server.origin}${mirrorPath} (from ${sourcesFile}) with a token.`,
      'OK       served:1b: 2 files from org/served-GGUF served, 1 MB',
      'Summary: 1 OK.',
    ])
    expect(server.requests.map((request) => `${request.method} ${request.headers.authorization}`)).toEqual(['HEAD Bearer tok-2', 'HEAD Bearer tok-2'])
  })

  it('refuses a custom source without allowCacheFill and sends nothing; the origin needs no flag', async () => {
    const catalog = validateOnDeviceModelCatalog({ models: [rawCatalog.models[0]] })
    const urls: string[] = []
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(`${init?.method} ${typeof url === 'string' ? url : url instanceof URL ? url.href : url.url}`)
      return new Response(null, { status: 200, headers: { 'content-length': '40' } })
    }
    const custom = probeMirror({ sources: { huggingface: 'https://mirror.example.com/hf' }, catalog, fetchImpl: fakeFetch })
    await expect(custom).rejects.toBeInstanceOf(ComponentError)
    await expect(custom).rejects.toThrow(/may download and cache the whole file for each HEAD/u)
    expect(urls).toEqual([])
    const origin = await probeMirror({ sources: {}, catalog, fetchImpl: fakeFetch })
    expect(origin.map((line) => line.tag)).toEqual(['served:1b'])
    expect(urls.every((entry) => entry.startsWith('HEAD https://huggingface.co/'))).toBe(true)
    expect(urls.length).toBe(2)
  })

  it('the script exits 2 with the refusal for a custom source without --allow-cache-fill', async () => {
    const sourcesFile = join(dir, 'refused-sources.json')
    writeFileSync(sourcesFile, JSON.stringify({ huggingface: `${server.origin}${mirrorPath}` }))
    server.requests.length = 0
    const failure = await promisify(execFile)(process.execPath, ['--import', './scripts/lib/tsImportHooks.mjs', 'scripts/mirror-probe.mjs', '--sources', sourcesFile], {
      env: { PATH: process.env.PATH ?? '', HOME: dir },
    }).catch((error: { code: number; stderr: string }) => error)
    expect(failure).toMatchObject({ code: 2 })
    expect((failure as { stderr: string }).stderr).toContain('--allow-cache-fill')
    expect(server.requests).toEqual([])
  })
})
