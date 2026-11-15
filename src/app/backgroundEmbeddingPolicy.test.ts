// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { embeddingTarget } from '../domain/consents'
import { backgroundEmbeddingGate } from './backgroundEmbeddingPolicy'
import { embeddingStatusLabel, semanticIndexNoticeLabel, shownEmbeddingStatus } from './backgroundEmbeddingPolicy'

describe('embeddingTarget', () => {
  it.each([
    ['http://localhost:11434', 'localhost:11434', true],
    ['http://127.0.0.1:11434/', '127.0.0.1:11434', true],
    ['http://127.8.0.1:11434', '127.8.0.1:11434', true],
    ['http://[::1]:11434', '[::1]:11434', true],
    ['http://ollama.localhost:11434', 'ollama.localhost:11434', true],
    ['http://192.168.1.20:11434', '192.168.1.20:11434', false],
    ['http://studio.local:11434', 'studio.local:11434', false],
    ['https://ollama.example.com', 'ollama.example.com', false],
  ])('%s → %s (loopback %s)', (url, host, loopback) => {
    expect(embeddingTarget(url, null)).toEqual({ host, loopback, consented: loopback })
    expect(embeddingTarget(url, host).consented).toBe(true)
    expect(embeddingTarget(url, 'other.local:11434').consented).toBe(loopback)
  })

  it('treats an unparseable URL as a remote host (never silently local)', () => {
    expect(embeddingTarget('not a url', null)).toMatchObject({ loopback: false, consented: false })
  })
})

describe('backgroundEmbeddingGate', () => {
  const local = 'http://localhost:11434'
  const lan = 'http://192.168.1.20:11434'

  it('local URL on AC power runs without any consent', () => {
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: local, embeddingModel: 'nomic-embed-text', powerSource: 'ac', remoteConsentHost: null }))
      .toEqual({ state: 'run', host: 'localhost:11434', loopback: true, consented: true })
  })

  it('LAN URL is blocked until consent names that host', () => {
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: lan, embeddingModel: 'nomic-embed-text', powerSource: 'ac', remoteConsentHost: null }))
      .toEqual({ state: 'needs-consent', host: '192.168.1.20:11434', loopback: false, consented: false })
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: lan, embeddingModel: 'nomic-embed-text', powerSource: 'ac', remoteConsentHost: '192.168.1.99:11434' }).state)
      .toBe('needs-consent')
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: lan, embeddingModel: 'nomic-embed-text', powerSource: 'ac', remoteConsentHost: '192.168.1.20:11434' }).state)
      .toBe('run')
  })

  it('battery (or unknown power) pauses background indexing, local or remote', () => {
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: local, embeddingModel: 'nomic-embed-text', powerSource: 'battery', remoteConsentHost: null }).state)
      .toBe('paused-battery')
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: local, embeddingModel: 'nomic-embed-text', powerSource: 'unknown', remoteConsentHost: null }).state)
      .toBe('paused-battery')
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: lan, embeddingModel: 'nomic-embed-text', powerSource: 'battery', remoteConsentHost: '192.168.1.20:11434' }).state)
      .toBe('paused-battery')
  })

  it('no embedding model means disabled', () => {
    expect(backgroundEmbeddingGate({ ollamaBaseUrl: local, embeddingModel: '', powerSource: 'ac', remoteConsentHost: null }).state)
      .toBe('disabled')
  })
})

describe('shownEmbeddingStatus and its Settings label (J6-2)', () => {
  const counts = { model: 'nomic-embed-text', embedded: 3, total: 10 }
  it.each([
    ['idle', 'paused-battery', 'paused-battery', 'Paused on battery power: 3 of 10 objects embedded. Embedding resumes when this device is plugged in.'],
    ['error', 'needs-consent', 'needs-consent', 'Waiting for your consent to send vault text to this Ollama host: 3 of 10 objects embedded.'],
    ['unavailable', 'paused-battery', 'paused-battery', 'Paused on battery power: 3 of 10 objects embedded. Embedding resumes when this device is plugged in.'],
    ['running', 'paused-battery', 'running', 'Embedding objects… 3 of 10.'],
    ['idle', 'run', 'idle', '3 of 10 objects embedded.'],
    ['unavailable', 'run', 'unavailable', 'Ollama is not reachable. Embeddings will resume automatically.'],
  ] as const)('a %s pipeline under a %s gate shows %s', (pipeline, gate, shown, label) => {
    const status = shownEmbeddingStatus({ ...counts, state: pipeline }, gate)
    expect(status.state).toBe(shown)
    expect(embeddingStatusLabel(counts.model, status)).toBe(label)
  })

  it('says semantic search is off without an embedding model, whatever the gate', () => {
    expect(embeddingStatusLabel('', shownEmbeddingStatus({ ...counts, state: 'idle' }, 'needs-consent'))).toBe('Semantic search is disabled.')
  })
})

describe('semanticIndexNoticeLabel (FEAT-SEARCH-INDEX-STATUS)', () => {
  const counts = { embedded: 3, total: 10 }
  it.each([
    ['idle', 'paused-battery', 'Paused on battery power: 3 of 10 objects embedded. Embedding resumes when this device is plugged in.'],
    ['idle', 'needs-consent', 'Waiting for your consent to send vault text to this Ollama host: 3 of 10 objects embedded.'],
    ['running', 'paused-battery', null],
    ['idle', 'run', null],
    ['error', 'run', null],
    ['unavailable', 'run', null],
  ] as const)('a %s pipeline under a %s gate gives %s', (pipeline, gate, label) => {
    expect(semanticIndexNoticeLabel('nomic-embed-text', shownEmbeddingStatus({ ...counts, state: pipeline }, gate))).toBe(label)
  })

  it('gives nothing without an embedding model', () => {
    expect(semanticIndexNoticeLabel('', shownEmbeddingStatus({ ...counts, state: 'idle' }, 'paused-battery'))).toBeNull()
  })
})
