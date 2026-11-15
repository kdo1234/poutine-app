import { describe, expect, it, vi } from 'vitest'
import { deleteRemoteSyncTokenSecret, providerKeySecretName, registerSecretIpc, remoteSyncTokenDestination, secretIpcChannels } from './secretIpc'
import { createSecretDestinations } from './secretDestinations'

function registeredHandlers() {
  const values = new Map<string, string>()
  const store = {
    has: vi.fn(async (name: string) => values.has(name)),
    get: vi.fn(async (name: string) => values.get(name) ?? null),
    set: vi.fn(async (name: string, value: string) => { values.set(name, value) }),
    delete: vi.fn(async (name: string) => { values.delete(name) }),
    names: vi.fn(async (prefix: string) => [...values.keys()].filter((name) => name.startsWith(prefix))),
  }
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  registerSecretIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }, store, {
    destinations: createSecretDestinations({ store, confirm: vi.fn(async () => false) }),
  })
  return { handlers, values }
}

describe('secret IPC', () => {
  it('registers exactly the channels it declares', () => {
    expect([...registeredHandlers().handlers.keys()].sort()).toEqual([...secretIpcChannels].sort())
  })

  it('names a secret only for a keyed provider', () => {
    expect(providerKeySecretName('anthropic')).toBe('apiKey_anthropic')
    expect(() => providerKeySecretName('ollama')).toThrow('Unknown API key provider.')
  })

  it('binds a remote token only to https or a strict loopback remote', () => {
    expect(remoteSyncTokenDestination('https://github.com/a/b')).toMatch(/^https:\/\/github\.com/u)
    expect(remoteSyncTokenDestination('http://github.com/a/b')).toBe('')
  })

  it('saves a provider key and its destination, and deleting it clears both', async () => {
    const { handlers, values } = registeredHandlers()
    await handlers.get('secrets:setProviderKey')?.({}, 'openai', ' sk-1 ', 'https://api.openai.com/v1')
    expect(values.get('apiKey_openai')).toBe('sk-1')
    expect([...values.keys()].some((key) => key.startsWith('dest_'))).toBe(true)
    await handlers.get('secrets:deleteProviderKey')?.({}, 'openai')
    expect([...values.keys()]).toEqual([])
  })

  it('deletes a vault\'s remote sync token, and is a no-op when none is stored', async () => {
    const values = new Map([['remoteSyncToken_vault_old', 'tok'], ['remoteSyncToken_vault_other', 'keep']])
    const store = { delete: vi.fn(async (name: string) => { values.delete(name) }) }
    const destinations = { clear: vi.fn(async () => {}) }
    await deleteRemoteSyncTokenSecret('vault_old', store, destinations)
    await deleteRemoteSyncTokenSecret('vault_old', store, destinations)
    expect([...values.keys()]).toEqual(['remoteSyncToken_vault_other'])
    expect(destinations.clear).toHaveBeenCalledWith('remoteSyncToken_vault_old')
  })
})
