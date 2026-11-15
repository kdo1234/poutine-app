import { describe, expect, it, vi } from 'vitest'
import { createSchemeFetchPort } from './schemeFetchTransport'
import { createServicePortTransport } from './servicePortTransport'
import { indexValueJson, unpackIndexValue } from './wireValues'
import { indexReadMessage, type IndexChangedEvent } from './indexWireProtocol'
import { at } from '../../../test/at';

/**
 * The read-model client's port over fetch (READ-6, READ-7): the iOS owner's `poutine-index:`
 * scheme and the browser harness speak this protocol; the transport above it is the desktop's.
 */

type Call = { url: string; body: string; signal: AbortSignal }

function fakeOwner(answer: (call: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = []
  const changed = new Set<(event: IndexChangedEvent) => void>()
  const fetch = vi.fn(async (url: string, init: { body: string; signal: AbortSignal }) => {
    const call = { url, body: init.body, signal: init.signal }
    calls.push(call)
    const value = await answer(call)
    if (init.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    return { ok: true, status: 200, text: async () => indexValueJson(value) }
  })
  const subscribe = vi.fn((listener: (event: IndexChangedEvent) => void) => {
    changed.add(listener)
    return () => { changed.delete(listener) }
  })
  return { calls, fetch, subscribe, broadcast: (event: IndexChangedEvent) => { for (const listener of changed) listener(event) }, listeners: () => changed.size }
}

describe('the scheme fetch port', () => {
  it('posts a read as `read?id=&op=&scope=&supersedes=` with the wire-JSON arguments, and answers the outcome as the result', async () => {
    const owner = fakeOwner(() => ({ ok: true, value: { rows: [{ id: 'task_1', blob: new Uint8Array([1, 2]) }], totalCount: 1 } }))
    const transport = createServicePortTransport()
    transport.attachPort(createSchemeFetchPort({ baseUrl: 'poutine-index://index', fetch: owner.fetch, subscribe: owner.subscribe }))

    const value = await transport.execute({ op: 'listRows', args: { input: { kind: 'task', page: { limit: 1, offset: 0 } } }, scope: 'vault_a' })

    expect(value).toEqual({ rows: [{ id: 'task_1', blob: new Uint8Array([1, 2]) }], totalCount: 1 })
    const url = new URL(at(owner.calls, 0).url)
    expect(`${url.protocol}//${url.host}${url.pathname}`).toBe('poutine-index://index/read')
    expect(url.searchParams.get('op')).toBe('listRows')
    expect(JSON.parse(url.searchParams.get('scope') ?? '')).toBe('vault_a')
    expect(Number(url.searchParams.get('id'))).toBeGreaterThan(0)
    expect(unpackIndexValue(JSON.parse(at(owner.calls, 0).body))).toEqual({ input: { kind: 'task', page: { limit: 1, offset: 0 } } })
    transport.dispose()
  })

  it('answers a typed failure as the read\'s error, and a failed fetch as unavailable', async () => {
    let fail = true
    const owner = fakeOwner(() => {
      if (fail) throw new Error('the owner is gone')
      return { ok: false, reason: 'read-failed' }
    })
    const transport = createServicePortTransport()
    transport.attachPort(createSchemeFetchPort({ baseUrl: 'poutine-index://index', fetch: owner.fetch, subscribe: owner.subscribe }))
    await expect(transport.execute({ op: 'persistedObjectIds', args: {}, scope: 'vault_a' })).rejects.toThrow(indexReadMessage('unavailable'))
    fail = false
    await expect(transport.execute({ op: 'persistedObjectIds', args: {}, scope: 'vault_a' })).rejects.toThrow(indexReadMessage('read-failed'))
    transport.dispose()
  })

  it('aborts a cancelled read\'s fetch (the owner cancels its read when the request stops)', async () => {
    let release: () => void = () => undefined
    const owner = fakeOwner(() => new Promise((resolve) => { release = () => resolve({ ok: true, value: [] }) }))
    const port = createSchemeFetchPort({ baseUrl: 'poutine-index://index', fetch: owner.fetch, subscribe: owner.subscribe })
    const results: unknown[] = []
    port.addEventListener('message', (event) => results.push(event.data))
    port.postMessage({ type: 'read', id: 7, op: 'persistedObjectIds', args: {}, scope: 'vault_a' })
    await vi.waitFor(() => expect(owner.calls).toHaveLength(1))
    port.postMessage({ type: 'cancel', id: 7 })
    expect(at(owner.calls, 0).signal.aborted).toBe(true)
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(results).toEqual([])
  })

  it('delivers the owner\'s change broadcasts once subscribed, and stops them and every fetch on close', async () => {
    const owner = fakeOwner(() => new Promise(() => undefined))
    const port = createSchemeFetchPort({ baseUrl: 'poutine-index://index', fetch: owner.fetch, subscribe: owner.subscribe })
    const messages: unknown[] = []
    port.addEventListener('message', (event) => messages.push(event.data))
    owner.broadcast({ vaultId: 'vault_a', indexVersion: 1, changed: [{ kind: '*' }] })
    expect(messages).toEqual([])
    port.postMessage({ type: 'subscribe' })
    owner.broadcast({ vaultId: 'vault_a', indexVersion: 2, changed: [{ kind: 'task', id: 'task_1' }] })
    expect(messages).toEqual([{ type: 'changed', vaultId: 'vault_a', indexVersion: 2, changed: [{ kind: 'task', id: 'task_1' }] }])

    port.postMessage({ type: 'read', id: 1, op: 'persistedObjectIds', args: {}, scope: 'vault_a' })
    await vi.waitFor(() => expect(owner.calls).toHaveLength(1))
    port.close()
    expect(owner.listeners()).toBe(0)
    expect(at(owner.calls, 0).signal.aborted).toBe(true)
  })

  it('posts a store command to `store`', async () => {
    const owner = fakeOwner(() => ({ ok: true, value: null }))
    const transport = createServicePortTransport()
    transport.attachPort(createSchemeFetchPort({ baseUrl: '/__poutine-index/page-1', fetch: owner.fetch, subscribe: owner.subscribe }))
    await transport.store({ store: 'embeddings', vaultId: 'vault_a', action: 'clear' } as never)
    expect(at(owner.calls, 0).url).toBe('/__poutine-index/page-1/store')
    expect(JSON.parse(at(owner.calls, 0).body)).toEqual({ store: 'embeddings', vaultId: 'vault_a', action: 'clear' })
    transport.dispose()
  })
})
