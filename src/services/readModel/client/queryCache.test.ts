import { describe, expect, it, vi } from 'vitest'
import { createReadModelClient } from './client'
import { createReadModelQueryCache } from './queryCache'
import type { ReadModelChangeEvent, ReadModelChangeListener, ReadModelRequest, ReadModelTransport } from './types'
import { at } from '../../../test/at';

// READ-7: the query cache behind the read-model hooks — dedupe, stale-while-revalidate,
// invalidation by kind and id, and cancellation of superseded requests.

type Pending = { request: ReadModelRequest; signal?: AbortSignal; resolve: (value: unknown) => void; reject: (error: unknown) => void }

function controlledTransport() {
  const pending: Pending[] = []
  const listeners = new Set<ReadModelChangeListener>()
  const transport: ReadModelTransport = {
    execute(request, options = {}) {
      return new Promise((resolve, reject) => {
        pending.push({ request, signal: options.signal, resolve, reject })
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  let version = 0
  return {
    transport,
    pending,
    emit(event: Omit<ReadModelChangeEvent, 'indexVersion'>) {
      version += 1
      for (const listener of listeners) listener({ ...event, indexVersion: version })
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup() {
  const control = controlledTransport()
  const client = createReadModelClient(control.transport)
  const cache = createReadModelQueryCache(client)
  return { ...control, client, cache }
}

const taskList = { input: { kind: 'task' as const, search: '', filters: { archive: 'active' as const }, page: { limit: 10, offset: 0 } } }

describe('read-model query cache (READ-7)', () => {
  it('sends one request for every subscriber of the same question (dedupe), keyed by scope, op and args', async () => {
    const { cache, pending } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    // The same args in another key order are the same question.
    expect(cache.key('listRows', { input: { ...taskList.input, page: { offset: 0, limit: 10 } } }, 'vault_a')).toBe(key)
    expect(cache.key('listRows', taskList, 'vault_b')).not.toBe(key)
    const first = vi.fn()
    const second = vi.fn()
    cache.subscribe(key, first)
    cache.subscribe(key, second)
    expect(pending).toHaveLength(1)
    expect(at(pending, 0).request).toEqual({ op: 'listRows', args: taskList, scope: 'vault_a' })
    expect(cache.snapshot(key).status).toBe('loading')
    at(pending, 0).resolve({ rows: [{ id: 'task_1' }], totalCount: 1 })
    await flush()
    expect(cache.snapshot(key)).toMatchObject({ status: 'success', data: { totalCount: 1 }, isFetching: false })
    expect(first).toHaveBeenCalled()
    expect(second).toHaveBeenCalled()
  })

  it('keeps the last answer while an invalidated question revalidates (stale-while-revalidate)', async () => {
    const { cache, pending, emit } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    cache.subscribe(key, () => undefined)
    at(pending, 0).resolve({ rows: [], totalCount: 1 })
    await flush()
    emit({ vaultId: 'vault_a', changed: [{ kind: 'task', id: 'task_2' }] })
    expect(pending).toHaveLength(2)
    expect(cache.snapshot(key)).toMatchObject({ status: 'success', data: { totalCount: 1 }, isFetching: true })
    at(pending, 1).resolve({ rows: [], totalCount: 2 })
    await flush()
    expect(cache.snapshot(key)).toMatchObject({ status: 'success', data: { totalCount: 2 }, isFetching: false })
  })

  it('invalidates by vault, kind and id; meta changes leave object reads alone', async () => {
    const { cache, pending, emit } = setup()
    const list = cache.key('listRows', taskList, 'vault_a')
    const people = cache.key('personRoster', {}, 'vault_a')
    const exists = cache.key('existingObjectIds', { kind: 'task', ids: ['task_1'] }, 'vault_a')
    for (const key of [list, people, exists]) cache.subscribe(key, () => undefined)
    pending.splice(0).forEach((entry) => entry.resolve([]))
    await flush()
    const requested = () => pending.splice(0).map((entry) => entry.request.op)

    emit({ vaultId: 'vault_b', changed: [{ kind: '*' }] })
    expect(requested()).toEqual([])
    emit({ vaultId: 'vault_a', changed: [{ kind: 'task', id: 'task_9' }] })
    // A task change re-reads lists (rows carry related data), not another task's existence.
    expect(requested().sort()).toEqual(['listRows', 'personRoster'])
    emit({ vaultId: 'vault_a', changed: [{ kind: 'task', id: 'task_1' }] })
    expect(requested().sort()).toEqual(['existingObjectIds', 'listRows', 'personRoster'])
    emit({ vaultId: 'vault_a', changed: [{ kind: 'person' }] })
    expect(requested().sort()).toEqual(['listRows', 'personRoster'])
    emit({ vaultId: 'vault_a', changed: [{ kind: 'embedding' }] })
    expect(requested()).toEqual([])
    emit({ vaultId: 'vault_a', changed: [{ kind: '*' }] })
    expect(requested().sort()).toEqual(['existingObjectIds', 'listRows', 'personRoster'])
  })

  it('marks unsubscribed answers stale and refetches them on the next subscribe', async () => {
    const { cache, pending, emit } = setup()
    const key = cache.key('personRoster', {}, 'vault_a')
    const stop = cache.subscribe(key, () => undefined)
    at(pending, 0).resolve([{ id: 'person_1' }])
    await flush()
    stop()
    emit({ vaultId: 'vault_a', changed: [{ kind: 'person' }] })
    expect(pending).toHaveLength(1)
    cache.subscribe(key, () => undefined)
    expect(pending).toHaveLength(2)
    expect(cache.snapshot(key).data).toEqual([{ id: 'person_1' }])
  })

  it('drops a superseded answer and aborts its request', async () => {
    const { cache, pending, emit } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    cache.subscribe(key, () => undefined)
    emit({ vaultId: 'vault_a', changed: [{ kind: 'task' }] })
    expect(pending).toHaveLength(2)
    expect(at(pending, 0).signal?.aborted).toBe(true)
    at(pending, 1).resolve({ totalCount: 2 })
    at(pending, 0).resolve({ totalCount: 1 })
    await flush()
    expect(cache.snapshot(key).data).toEqual({ totalCount: 2 })
  })

  it('cancels the request of a question nobody waits for any more', async () => {
    const { cache, pending } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    const stop = cache.subscribe(key, () => undefined)
    stop()
    expect(at(pending, 0).signal?.aborted).toBe(true)
    at(pending, 0).resolve({ totalCount: 1 })
    await flush()
    expect(cache.snapshot(key).data).toBeUndefined()
  })

  it('answers a failed read as an error with no data (READ-5), never the last answer passing for current', async () => {
    const { cache, pending, emit } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    cache.subscribe(key, () => undefined)
    at(pending, 0).resolve({ totalCount: 1 })
    await flush()
    emit({ vaultId: 'vault_a', changed: [{ kind: '*' }] })
    at(pending, 1).reject(new Error('closed'))
    await flush()
    expect(cache.snapshot(key)).toMatchObject({ status: 'error', data: undefined })
    // A list's Retry asks the failed read again (SE8); an answered read is not asked again.
    const answered = cache.key('listRows', { input: { ...taskList.input, search: 'x' } }, 'vault_a')
    cache.subscribe(answered, () => undefined)
    at(pending, 2).resolve({ totalCount: 0 })
    await flush()
    cache.retryFailed()
    expect(pending).toHaveLength(4)
    at(pending, 3).resolve({ totalCount: 2 })
    await flush()
    expect(cache.snapshot(key)).toMatchObject({ status: 'success', data: { totalCount: 2 } })
  })

  it('fetch dedupes with the request in flight', async () => {
    const { cache, pending } = setup()
    const key = cache.key('listRows', taskList, 'vault_a')
    const first = cache.load(key)
    const second = cache.load(key)
    expect(pending).toHaveLength(1)
    at(pending, 0).resolve({ totalCount: 3 })
    await Promise.all([first, second])
    expect(cache.snapshot(key).data).toEqual({ totalCount: 3 })
  })
})
