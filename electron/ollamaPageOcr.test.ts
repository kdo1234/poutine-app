import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { macPageOcrEngines, ollamaOcrPrompt, ollamaPageReader, recognizePageWithOllama, type OllamaPassProbe } from './ollamaPageOcr'

let server: Server | null = null
/** Servers kept listening until the file ends: a request the test aborted may still dial after it. */
const keptServers: Server[] = []

/** A local Ollama stand-in on a loopback port: real fetch, no network. */
async function fakeOllama(handler: (body: Record<string, unknown>, request: IncomingMessage, response: ServerResponse) => void, options: { keepUntilFileEnds?: boolean } = {}) {
  server = createServer((request, response) => {
    // No keep-alive socket outlives the test (the socket guard refuses a dial once the server closed).
    response.setHeader('connection', 'close')
    let text = ''
    request.on('data', (chunk: Buffer) => { text += chunk.toString('utf8') })
    request.on('end', () => handler(text ? JSON.parse(text) as Record<string, unknown> : {}, request, response))
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const address = `http://127.0.0.1:${(server?.address() as AddressInfo).port}`
  if (options.keepUntilFileEnds && server) {
    keptServers.push(server)
    server = null
  }
  return address
}

afterAll(async () => {
  for (const kept of keptServers) {
    kept.closeAllConnections()
    await new Promise<void>((resolve) => kept.close(() => resolve()))
  }
})

afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
})

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

describe('recognizePageWithOllama', () => {
  it('posts the page to /api/generate and returns its Markdown and plain text', async () => {
    const seen: { path?: string; body?: Record<string, unknown> } = {}
    const baseUrl = await fakeOllama((body, request, response) => {
      seen.path = request.url
      seen.body = body
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ model: 'qwen2.5vl:7b', response: '# Invoice 42\n\n- **Total** due\n', done: true }))
    })
    const page = await recognizePageWithOllama({ baseUrl, model: 'qwen2.5vl:7b', bytes: jpeg, keepAlive: '5m' })
    expect(seen.path).toBe('/api/generate')
    expect(seen.body).toEqual({
      model: 'qwen2.5vl:7b',
      prompt: ollamaOcrPrompt,
      images: [Buffer.from(jpeg).toString('base64')],
      stream: false,
      options: { temperature: 0 },
      keep_alive: '5m',
    })
    expect(page).toEqual({ engine: 'ollama:qwen2.5vl:7b', markdown: '# Invoice 42\n\n- **Total** due', text: 'Invoice 42\n\nTotal due', blocks: [] })
  })

  it.each([
    ['a fence around the whole answer is removed', '```markdown\nINVOICE 42\nTOTAL 58\n```', 'INVOICE 42\nTOTAL 58'],
    ['a bare fence around the whole answer is removed', '```\nINVOICE 42\n```', 'INVOICE 42'],
    ['a fence inside the text is kept', 'Total\n```\ncode\n```', 'Total\n```\ncode\n```'],
  ])('%s', async (_name, answer, markdown) => {
    const baseUrl = await fakeOllama((_body, _request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ model: 'mistral-small3.1', response: answer, done: true }))
    })
    const page = await recognizePageWithOllama({ baseUrl, model: 'mistral-small3.1', bytes: jpeg })
    expect(page.markdown).toBe(markdown)
  })

  it('says why an Ollama error failed the page', async () => {
    const baseUrl = await fakeOllama((_body, _request, response) => {
      response.statusCode = 404
      response.end(JSON.stringify({ error: 'model "qwen2.5vl:7b" not found, try pulling it first' }))
    })
    await expect(recognizePageWithOllama({ baseUrl, model: 'qwen2.5vl:7b', bytes: jpeg })).rejects.toThrow('Ollama could not read the page: model "qwen2.5vl:7b" not found, try pulling it first')
  })

  it('gives up after its timeout', async () => {
    // The answer starts and never ends, so the limit falls while the body streams: the dial is done before the test ends.
    const baseUrl = await fakeOllama((_body, _request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"response":"Inv')
    }, { keepUntilFileEnds: true })
    await expect(recognizePageWithOllama({ baseUrl, model: 'm', bytes: jpeg, timeoutMs: 400 })).rejects.toThrow('Ollama did not read the page within 1 s.')
  })

  it('refuses an answer without a response text', async () => {
    const baseUrl = await fakeOllama((_body, _request, response) => { response.end('{"done":true}') })
    await expect(recognizePageWithOllama({ baseUrl, model: 'm', bytes: jpeg })).rejects.toThrow('without a response text')
  })
})

describe('ollamaPageReader', () => {
  const probe = (installed: boolean, images: boolean | null): OllamaPassProbe & { asked: string[] } => {
    const asked: string[] = []
    return {
      asked,
      installed: async (model, baseUrl) => { asked.push(`installed ${model} ${baseUrl}`); return installed },
      takesImages: async (model) => { asked.push(`images ${model}`); return images },
    }
  }

  it('runs the configured model on this Mac when it is installed and takes images', async () => {
    const ready = probe(true, true)
    const reader = await ollamaPageReader({}, ready)
    expect(reader?.model).toBe('qwen2.5vl:7b')
    expect(ready.asked).toEqual(['installed qwen2.5vl:7b http://localhost:11434', 'images qwen2.5vl:7b'])
  })

  it.each([
    ['turned off', { ocrOllamaEnabled: false }, probe(true, true)],
    ['no model named', { ocrOllamaModel: '' }, probe(true, true)],
    ['the model is missing', {}, probe(false, true)],
    ['the model takes no images', {}, probe(true, false)],
    ['the server cannot say', {}, probe(true, null)],
    ['another machine without consent', { ollamaBaseUrl: 'http://10.0.0.5:11434' }, probe(true, true)],
    ['consent for a different host', { ollamaBaseUrl: 'http://10.0.0.5:11434', remoteEmbeddingConsentHost: '10.0.0.6:11434' }, probe(true, true)],
  ])('does not run when %s', async (_name, settings, check) => {
    expect(await ollamaPageReader(settings, check)).toBeNull()
  })

  it('runs on another machine with consent for that host (D12)', async () => {
    const reader = await ollamaPageReader({ ollamaBaseUrl: 'http://10.0.0.5:11434', remoteEmbeddingConsentHost: '10.0.0.5:11434' }, probe(true, true))
    expect(reader?.model).toBe('qwen2.5vl:7b')
  })

  it('an Ollama that cannot be reached: Vision still reads and the failure is logged', async () => {
    const logged: string[] = []
    const engines = macPageOcrEngines({
      readSettings: async () => ({}),
      vision: () => async () => ({ engine: 'apple-vision', text: '', markdown: '', blocks: [] }),
      log: (event) => { logged.push(event) },
      probe: { installed: async () => { throw new Error('Unable to connect to Ollama') }, takesImages: async () => true },
    })
    const answer = await engines()
    expect(answer.ollama).toBeNull()
    expect(answer.vision).not.toBeNull()
    expect(logged).toEqual(['source_text.ollama_unavailable'])
  })

  it('the real probe asks the Ollama inventory and the image capability', async () => {
    const baseUrl = await fakeOllama((body, request, response) => {
      response.setHeader('content-type', 'application/json')
      if (request.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'qwen2.5vl:7b', model: 'qwen2.5vl:7b' }] }))
      else if (request.url === '/api/ps') response.end(JSON.stringify({ models: [] }))
      else if (request.url === '/api/show') response.end(JSON.stringify({ capabilities: body.model === 'qwen2.5vl:7b' ? ['completion', 'vision'] : ['completion'] }))
      else { response.statusCode = 404; response.end('{}') }
    })
    expect((await ollamaPageReader({ ollamaBaseUrl: baseUrl }))?.model).toBe('qwen2.5vl:7b')
    expect(await ollamaPageReader({ ollamaBaseUrl: baseUrl, ocrOllamaModel: 'llama3.2:3b' })).toBeNull()
  })
})

describe('macPageOcrEngines', () => {
  it('reads the settings once per interval and has no Vision without the helper', async () => {
    let reads = 0
    let clock = 0
    const engines = macPageOcrEngines({
      readSettings: async () => { reads += 1; return { ocrOllamaEnabled: false, ocrAgreementThreshold: 0.8 } },
      vision: () => null,
      log: () => {},
      nowMs: () => clock,
      ttlMs: 1000,
    })
    expect(await engines()).toEqual({ vision: null, ollama: null, threshold: 0.8 })
    clock = 999
    await engines()
    expect(reads).toBe(1)
    clock = 1000
    await engines()
    expect(reads).toBe(2)
  })
})
