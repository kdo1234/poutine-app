import { describe, expect, it, vi } from 'vitest'
import { createSecretDestinations, isKnownLocalServiceDestination, normalizedSecretDestination } from './secretDestinations'

function memoryStore() {
  const values = new Map<string, string>()
  return {
    values,
    get: vi.fn(async (name: string) => values.get(name) ?? null),
    set: vi.fn(async (name: string, value: string) => { values.set(name, value) }),
    delete: vi.fn(async (name: string) => { values.delete(name) }),
  }
}

describe('secret destinations', () => {
  it('normalizes only credential-free http(s) URLs', () => {
    expect(normalizedSecretDestination('https://Host.example:443/a/?q=1#x')).toBe('https://host.example/a')
    expect(normalizedSecretDestination('https://user:pw@host.example')).toBe('')
    expect(normalizedSecretDestination('file:///etc')).toBe('')
    expect(normalizedSecretDestination(42)).toBe('')
  })

  it('asks once per destination even for concurrent requests, and remembers a refusal for the session', async () => {
    let answer: (value: boolean) => void = () => undefined
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve }))
    const destinations = createSecretDestinations({ store: memoryStore(), confirm })
    const first = destinations.approve('apiKey_openaiCompatible', 'https://llm.example', 'your key')
    const second = destinations.approve('apiKey_openaiCompatible', 'https://llm.example', 'your key')
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    answer(false)
    await expect(Promise.all([first, second])).resolves.toEqual([false, false])
    await expect(destinations.approve('apiKey_openaiCompatible', 'https://llm.example', 'your key')).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('re-saving a secret replaces its bindings and lifts earlier refusals', async () => {
    const confirm = vi.fn(async () => false)
    const destinations = createSecretDestinations({ store: memoryStore(), confirm })
    await destinations.approve('apiKey_openaiCompatible', 'https://llm.example', 'your key')
    await destinations.bindOnSave('apiKey_openaiCompatible', 'https://llm.example')
    await expect(destinations.approve('apiKey_openaiCompatible', 'https://llm.example', 'your key')).resolves.toBe(true)
    await expect(destinations.bound('apiKey_openaiCompatible')).resolves.toEqual(['https://llm.example'])
    await destinations.bindOnSave('apiKey_openaiCompatible', '')
    await expect(destinations.bound('apiKey_openaiCompatible')).resolves.toEqual([])
  })

  it('binds loopback without asking only for the local service the secret belongs to, at its default port (SEC-4)', async () => {
    const confirm = vi.fn(async () => false)
    const destinations = createSecretDestinations({ store: memoryStore(), confirm })
    await expect(destinations.approve('apiKey_openaiCompatible', 'http://localhost:4000', 'your key')).resolves.toBe(true)
    await expect(destinations.approve('apiKey_openaiCompatible', 'http://127.0.0.1:11434/v1', 'your key')).resolves.toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    // Any other loopback port, or another secret on a local service's port, asks like a remote host.
    await expect(destinations.approve('apiKey_openaiCompatible', 'http://localhost:8080', 'your key')).resolves.toBe(false)
    await expect(destinations.approve('apiKey_openai', 'http://localhost:4000', 'your key')).resolves.toBe(false)
    await expect(destinations.approve('apiKey_anthropic', 'http://127.0.0.1:3000', 'your key')).resolves.toBe(false)
    await expect(destinations.approve('remoteSyncToken_vault', 'http://localhost:3000', 'your token')).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledTimes(4)
    expect(isKnownLocalServiceDestination('apiKey_openaiCompatible', 'http://192.168.1.2:4000')).toBe(false)
    expect(isKnownLocalServiceDestination('apiKey_openaiCompatible', 'https://localhost')).toBe(false)
  })
})
