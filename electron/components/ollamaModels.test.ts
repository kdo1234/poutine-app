import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { OllamaModelSource } from '../../src/domain/ollamaModelSource'
import type { OllamaHuggingFaceImport } from '../../src/domain/onDeviceModels'
import type { EnginePrepareProgress } from '../../src/services/engines/engineTypes'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { createOllamaPullHost, ollamaPullProgressChannel } from './componentsIpc'
import { pullOllamaModel, type OllamaModelDeps } from './ollamaModels'

const revision = 'c'.repeat(40)
const weights = Buffer.alloc(50_000, 3)
const projector = Buffer.from('projector bytes')
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const ndjson = (lines: unknown[]) => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
const mirrorPath = '/artifactory/api/huggingfaceml/hf-remote'

describe('Ollama models through the component owner', () => {
  // One loopback server plays both the fake Ollama API (/api/...) and the Hugging Face mirror (/artifactory/api/huggingfaceml/hf-remote/...).
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let base = ''
  let uploaded: Record<string, number> = {}
  let created: Array<Record<string, unknown>> = []
  let blobStatus = 201

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'poutine-ollama-owner-'))
    server = await startComponentFixtureServer()
  })
  afterAll(async () => {
    await server.close()
    rmSync(base, { recursive: true, force: true })
  })

  afterEach(() => {
    server.requests.length = 0
    for (const key of Object.keys(server.routes)) delete server.routes[key]
    uploaded = {}
    created = []
    blobStatus = 201
  })

  function fakeOllama() {
    for (const [name, data] of [['w.gguf', weights], ['mmproj.gguf', projector]] as const) {
      const path = `/api/blobs/sha256:${sha256(data)}`
      server.routes[`HEAD ${path}`] = () => ({ status: path in uploaded ? 200 : 404 })
      server.routes[`POST ${path}`] = ({ body }) => {
        if (blobStatus !== 201) return { status: blobStatus, body: JSON.stringify({ error: 'digest mismatch' }) }
        uploaded[path] = body.length
        return { status: 201 }
      }
      server.routes[`${mirrorPath}/org/model-GGUF/resolve/${revision}/${name}`] = { body: data }
    }
    server.routes['POST /api/create'] = ({ body }) => {
      created.push(JSON.parse(body.toString('utf8')) as Record<string, unknown>)
      return { status: 200, body: JSON.stringify({ status: 'success' }) }
    }
    server.routes['POST /api/pull'] = { body: ndjson([
      { status: 'pulling manifest' },
      { status: 'pulling a', digest: 'a', total: 100, completed: 50 },
      { status: 'pulling b', digest: 'b', total: 300, completed: 0 },
      { status: 'pulling a', digest: 'a', total: 100, completed: 100 },
      { status: 'pulling b', digest: 'b', total: 300, completed: 300 },
      { status: 'verifying sha256 digest' },
      { status: 'success' },
    ]) }
  }

  const mapping = (overrides: Partial<OllamaHuggingFaceImport> = {}): OllamaHuggingFaceImport => ({
    repo: 'org/model-GGUF',
    revision,
    why: 'the fixture uploader',
    files: [
      { name: 'w.gguf', sha256: sha256(weights), size: weights.length, role: 'model' },
      { name: 'mmproj.gguf', sha256: sha256(projector), size: projector.length, role: 'projector' },
    ],
    template: '{{ .Prompt }}',
    parameters: { temperature: 0.6 },
    system: 'You are helpful.',
    license: 'Apache-2.0',
    renderer: 'gemma4',
    ...overrides,
  })

  /** `source` is every tag's effective choice; `mirror` sets a custom Hugging Face source on the fixture server. */
  function deps(overrides: Partial<OllamaModelDeps> & { source?: OllamaModelSource; mirror?: boolean } = {}): OllamaModelDeps {
    const root = join(mkdtempSync(join(base, 'profile-')), 'components')
    const { source = 'huggingface', mirror = true, ...rest } = overrides
    return {
      componentsRoot: () => root,
      sources: () => (mirror ? { huggingface: `${server.origin}${mirrorPath}` } : {}),
      modelSource: () => source,
      huggingFaceImport: () => mapping(),
      ollamaFetch: guardedFetch,
      downloadFetch: guardedFetch,
      ...rest,
    }
  }

  const stagingLeft = (owner: OllamaModelDeps) => (existsSync(owner.componentsRoot()) ? readdirSync(owner.componentsRoot()).filter((entry) => entry.startsWith('.staging-')) : [])
  const calls = () => server.requests.map((request) => `${request.method} ${request.url}`)

  it('with Ollama chosen, pulls from Ollama\'s registry with progress across layers, even with a Hugging Face mirror set', async () => {
    fakeOllama()
    const progress: Array<number | null> = []
    await pullOllamaModel(deps({ source: 'ollama' }), { model: 'granite4.1:3b', baseUrl: `${server.origin}/`, onProgress: (p) => progress.push(p.fraction) })
    expect(calls()).toEqual(['POST /api/pull'])
    expect(progress).toEqual([null, 0.5, 50 / 400, 100 / 400, 1, 1, 1])
  })

  it('surfaces a streamed Ollama pull error', async () => {
    server.routes['POST /api/pull'] = { body: ndjson([{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }]) }
    await expect(pullOllamaModel(deps({ source: 'ollama' }), { model: 'nope', baseUrl: server.origin })).rejects.toThrow('file does not exist')
  })

  it('refuses another machine\'s Ollama before any request', async () => {
    await expect(pullOllamaModel(deps(), { model: 'x', baseUrl: 'http://192.168.1.20:11434' })).rejects.toThrow(/this device/)
    expect(server.requests).toEqual([])
  })

  it('with Hugging Face chosen, imports the pinned GGUF files from the mirror with Ollama\'s template and settings, and never pulls', async () => {
    fakeOllama()
    const owner = deps()
    const progress: EnginePrepareProgress[] = []
    await pullOllamaModel(owner, { model: 'gemma4:12b', baseUrl: server.origin, onProgress: (p) => progress.push(p) })
    expect(calls()).not.toContain('POST /api/pull')
    expect(calls().filter((call) => call.startsWith(`GET ${mirrorPath}/`))).toEqual([
      `GET ${mirrorPath}/org/model-GGUF/resolve/${revision}/w.gguf`,
      `GET ${mirrorPath}/org/model-GGUF/resolve/${revision}/mmproj.gguf`,
    ])
    expect(uploaded).toEqual({ [`/api/blobs/sha256:${sha256(weights)}`]: weights.length, [`/api/blobs/sha256:${sha256(projector)}`]: projector.length })
    expect(created).toEqual([{
      model: 'gemma4:12b',
      files: { 'w.gguf': `sha256:${sha256(weights)}`, 'mmproj.gguf': `sha256:${sha256(projector)}` },
      template: '{{ .Prompt }}',
      parameters: { temperature: 0.6 },
      system: 'You are helpful.',
      license: 'Apache-2.0',
      renderer: 'gemma4',
      stream: false,
    }])
    expect(progress.at(-1)).toEqual({ phase: 'verify', fraction: 1, bytesCompleted: weights.length + projector.length, bytesTotal: weights.length + projector.length })
    expect(stagingLeft(owner)).toEqual([])

    // A blob Ollama already has is not uploaded again.
    server.requests.length = 0
    await pullOllamaModel(owner, { model: 'gemma4:12b', baseUrl: server.origin })
    expect(server.requests.filter((request) => request.method === 'POST' && request.url.startsWith('/api/blobs/'))).toEqual([])
  })

  it('follows each model\'s own choice', async () => {
    fakeOllama()
    const owner = deps({ modelSource: (tag) => (tag === 'gemma4:12b' ? 'huggingface' : 'ollama') })
    await pullOllamaModel(owner, { model: 'llama3.2:3b', baseUrl: server.origin })
    await pullOllamaModel(owner, { model: 'gemma4:12b', baseUrl: server.origin })
    expect(calls().filter((call) => call === 'POST /api/pull' || call === 'POST /api/create')).toEqual(['POST /api/pull', 'POST /api/create'])
  })

  type FailureCase = [string, Partial<OllamaModelDeps> & { mirror?: boolean }, () => void, RegExp]
  it.each<FailureCase>([
    ['a tag with no pinned files', { huggingFaceImport: () => undefined }, () => undefined, /the catalog pins no Hugging Face files for it/],
    ['a file that does not match its pin', { huggingFaceImport: () => mapping({ files: [{ name: 'w.gguf', sha256: '0'.repeat(64), size: weights.length, role: 'model' }] }) }, () => undefined, /doesn't match the pinned checksum/],
    ['Ollama refusing a blob (400 on a digest mismatch)', {}, () => { blobStatus = 400 }, /Ollama refused w\.gguf: digest mismatch/],
    ['Default huggingface.co behind the network guard', { mirror: false }, () => undefined, /Hugging Face \(huggingface\.co\) failed: Downloading from huggingface\.co failed: network guard/],
  ])('fails closed on %s, with no fallback to Ollama\'s registry', async (_label, overrides, arrange, detail) => {
    fakeOllama()
    arrange()
    const owner = deps(overrides)
    const promise = pullOllamaModel(owner, { model: 'gemma4:12b', baseUrl: server.origin })
    await expect(promise).rejects.toThrow(/^Downloading gemma4:12b from Hugging Face \(/)
    await expect(promise).rejects.toThrow(detail)
    expect(calls()).not.toContain('POST /api/pull')
    expect(calls()).not.toContain('POST /api/create')
    expect(stagingLeft(owner)).toEqual([])
  })

  it('runs for the window that asked: progress goes to it, a cancel stops the download, a bad request is refused', async () => {
    fakeOllama()
    server.routes[`${mirrorPath}/org/model-GGUF/resolve/${revision}/w.gguf`] = { body: weights, trickleMs: 20 }
    const sent: Array<{ channel: string; payload: { requestId: string } }> = []
    const sender = { send: (channel: string, payload: unknown) => { sent.push({ channel, payload: payload as { requestId: string } }) }, isDestroyed: () => false }
    const host = createOllamaPullHost(deps())
    expect(host.huggingFaceSource()).toEqual({ url: `${server.origin}${mirrorPath}`, custom: true })
    expect(createOllamaPullHost(deps({ mirror: false })).huggingFaceSource()).toEqual({ url: 'https://huggingface.co', custom: false })
    const running = host.pull(sender, { requestId: 'r1', model: 'gemma4:12b', baseUrl: server.origin })
    await expect(host.pull(sender, { requestId: 'r1', model: 'gemma4:12b', baseUrl: server.origin })).resolves.toMatchObject({ ok: false, reason: 'already-running' })
    while (!sent.some((event) => event.channel === ollamaPullProgressChannel)) await new Promise((resolve) => setTimeout(resolve, 5))
    host.cancel('r1')
    await expect(running).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })
    expect(sent.every((event) => event.payload.requestId === 'r1')).toBe(true)
    expect(created).toEqual([])
    await expect(host.pull(sender, { requestId: '../x', model: 'm', baseUrl: server.origin })).resolves.toMatchObject({ ok: false, reason: 'invalid-request' })
  })
})
