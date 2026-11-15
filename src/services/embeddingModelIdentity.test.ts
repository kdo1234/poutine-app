import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const listOllamaModels = vi.fn()
vi.mock(import('./ai'), async (importOriginal) => ({ ...(await importOriginal()), listOllamaModels: (...args: unknown[]) => listOllamaModels(...args) }))

vi.resetModules()
afterAll(() => { vi.resetModules() })
const { clearEmbeddingModelDigestCache, ollamaEmbeddingModelDigest, resolveEmbeddingModelProfile } = await import('./embeddingModelIdentity')
const { ServerConnectionError } = await import('./ai')

const inventory = (digest: string) => ({ baseUrl: 'http://localhost:11434', installed: [{ name: 'custom-embed:latest', model: 'custom-embed:latest', digest }], loaded: [], checkedAt: '' })

describe('embedding model identity (AI6)', () => {
  beforeEach(() => {
    clearEmbeddingModelDigestCache()
    listOllamaModels.mockReset()
  })

  it('keys a model the catalog does not know by the digest Ollama lists for it, read once a minute per server', async () => {
    listOllamaModels.mockResolvedValue(inventory('0123456789abcdef0123'))
    const lookup = ollamaEmbeddingModelDigest('http://localhost:11434')
    expect((await resolveEmbeddingModelProfile('custom-embed', lookup)).identity).toBe('custom-embed@ollama:0123456789abcdef')
    expect((await resolveEmbeddingModelProfile('custom-embed:latest', lookup)).identity).toBe('custom-embed@ollama:0123456789abcdef')
    expect(listOllamaModels).toHaveBeenCalledTimes(1)
  })

  it('keeps a catalog model keyed by the catalog digest and dimension, without asking the server', async () => {
    const lookup = ollamaEmbeddingModelDigest('http://localhost:11434')
    expect((await resolveEmbeddingModelProfile('nomic-embed-text', lookup)).identity).toMatch(/^nomic-embed-text@sha256:[0-9a-f]{16}\/768$/u)
    expect(listOllamaModels).not.toHaveBeenCalled()
  })

  it('keys a model the server does not list by its name, and reports a server that cannot list as unreachable', async () => {
    listOllamaModels.mockResolvedValueOnce({ ...inventory('x'), installed: [] })
    expect((await resolveEmbeddingModelProfile('custom-embed', ollamaEmbeddingModelDigest('http://a:11434'))).identity).toBe('custom-embed')
    listOllamaModels.mockRejectedValueOnce(new Error('connection refused'))
    await expect(resolveEmbeddingModelProfile('custom-embed', ollamaEmbeddingModelDigest('http://b:11434'))).rejects.toBeInstanceOf(ServerConnectionError)
  })
})
