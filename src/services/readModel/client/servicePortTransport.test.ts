import { describe, expect, it } from 'vitest'
import { createReadModelClient } from './client'
import { createReadModelQueryCache } from './queryCache'
import { connectServicePortTransport, createServicePortTransport, withVaultCurrentUsers, type ServicePortLike } from './servicePortTransport'
import { packIndexValue } from './wireValues'
import { isAbortError } from '../../../domain/errors'
import { isReadModelUnavailableError, ReadModelUnavailableError } from './types'
import { at } from '../../../test/at';

// READ-6 / READ-7: the desktop's transport — the window's MessagePort into the device index
// service. A fake service end answers what the window sends.

type Sent = Record<string, unknown> & { type: string; id?: number }

function fakePort() {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const sent: Sent[] = []
  let closed = false
  const port: ServicePortLike = {
    postMessage(message) { sent.push(message as Sent) },
    addEventListener(_type, listener) { listeners.add(listener) },
    removeEventListener(_type, listener) { listeners.delete(listener) },
    close() { closed = true },
  }
  return {
    port,
    sent,
    get closed() { return closed },
    reply(message: Record<string, unknown>) { for (const listener of [...listeners]) listener({ data: message }) },
    reads: () => sent.filter((message) => message.type === 'read'),
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('device index service transport', () => {
  it('sends one message per operation and unpacks the answer', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    expect(service.sent[0]).toEqual({ type: 'subscribe' })
    const client = createReadModelClient(transport)
    const answer = client.query('listRows', { input: { kind: 'task', page: { limit: 20, offset: 0 } } }, 'vault_a')
    const read = at(service.reads(), 0)
    expect(read).toMatchObject({ op: 'listRows', scope: 'vault_a' })
    const rows = Array.from({ length: 20 }, (_, index) => ({ kind: 'task', id: `task_${index}`, title: `T${index}` }))
    service.reply({ type: 'result', id: read.id, ok: true, value: packIndexValue({ rows, totalCount: 20, page: { limit: 20, offset: 0 } }) })
    await expect(answer).resolves.toMatchObject({ rows, totalCount: 20 })
  })

  it('queues requests made before the port arrives, and asks again on a new port (a restarted service)', async () => {
    const transport = createServicePortTransport()
    const client = createReadModelClient(transport)
    const answer = client.query('personIdsForEmail', { email: 'a@b.c' }, 'vault_a')
    const first = fakePort()
    transport.attachPort(first.port)
    expect(first.reads()).toHaveLength(1)
    const changes: string[] = []
    transport.subscribe((event) => changes.push(`${event.vaultId}:${event.changed.map((change) => change.kind).join(',')}`))
    const second = fakePort()
    transport.attachPort(second.port)
    expect(first.closed).toBe(true)
    expect(second.reads()).toHaveLength(1)
    // Every vault the window read may be stale after a restart.
    expect(changes).toEqual(['vault_a:*'])
    second.reply({ type: 'result', id: at(second.reads(), 0).id, ok: true, value: ['person_a'] })
    await expect(answer).resolves.toEqual(['person_a'])
  })

  it('maps unavailable to ReadModelUnavailableError, cancellation to an abort, and cancels an aborted read in the service', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    const client = createReadModelClient(transport)
    const unavailable = client.query('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, ['vault_a', 'vault_b'])
    service.reply({ type: 'result', id: at(service.reads(), 0).id, ok: false, reason: 'unavailable' })
    await expect(unavailable).rejects.toSatisfy(isReadModelUnavailableError)
    const controller = new AbortController()
    const aborted = client.query('teamSubteamEdges', {}, 'vault_a', { signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toSatisfy(isAbortError)
    expect(service.sent.at(-1)).toEqual({ type: 'cancel', id: at(service.reads(), 1).id })
  })

  it('sends the query cache entry as the request\'s supersedes slot, and invalidates the cache from broadcasts', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    const cache = createReadModelQueryCache(createReadModelClient(transport))
    const key = cache.key('listRows', { input: { kind: 'task', page: { limit: 5, offset: 0 } } }, 'vault_a')
    const stop = cache.subscribe(key, () => undefined)
    const first = at(service.reads(), 0)
    expect(first.supersedes).toBe(key)
    service.reply({ type: 'result', id: first.id, ok: true, value: { rows: [], totalCount: 0, page: { limit: 5, offset: 0 } } })
    await tick()
    service.reply({ type: 'changed', vaultId: 'vault_a', indexVersion: 4, changed: [{ kind: 'task', id: 'task_x' }], source: 'queue' })
    expect(service.reads()).toHaveLength(2)
    expect(at(service.reads(), 1).supersedes).toBe(key)
    // A broadcast for another vault leaves the entry alone.
    service.reply({ type: 'changed', vaultId: 'vault_b', indexVersion: 9, changed: [{ kind: 'task', id: 'task_y' }] })
    expect(service.reads()).toHaveLength(2)
    stop()
  })

  it('waits for a write\'s broadcast (read-your-writes), and names each vault\'s own current user in a session list', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    let seen = false
    const waited = transport.awaitIndexVersion('vault_a', 3).then(() => { seen = true })
    service.reply({ type: 'changed', vaultId: 'vault_a', indexVersion: 2, changed: [{ kind: 'task', id: 't' }] })
    await tick()
    expect(seen).toBe(false)
    service.reply({ type: 'changed', vaultId: 'vault_a', indexVersion: 3, changed: [{ kind: 'task', id: 't' }] })
    await waited
    expect(seen).toBe(true)
    // The answer says whether the broadcast arrived: seen, or the wait gave up (timed out).
    await expect(transport.awaitIndexVersion('vault_a', 3)).resolves.toBe(true)
    await expect(transport.awaitIndexVersion('vault_a', 4, 1)).resolves.toBe(false)

    transport.setSources([{ vaultId: 'vault_a', currentUserId: 'person_me' }, { vaultId: 'vault_b', currentUserId: 'person_me_b' }])
    void createReadModelClient(transport).query('listRows', { input: { kind: 'task', filters: { assigneeId: 'person_me', currentUserId: 'person_me' }, page: { limit: 5, offset: 0 } } }, ['vault_a', 'vault_b']).catch(() => undefined)
    expect(service.reads().at(-1)?.args).toMatchObject({ input: { filters: { currentUserId: 'person_me', vaultCurrentUserIds: { vault_b: 'person_me_b' } } } })
  })

  it('names a mounted vault with no current user as having none: "my tasks" never falls back to the primary\'s person id', () => {
    const args = { input: { kind: 'task', filters: { assigneeId: 'person_me', currentUserId: 'person_me' }, page: { limit: 5, offset: 0 } } }
    // The primary (first source) is the session user's vault, even with no currentUserId of its own.
    expect(withVaultCurrentUsers(args, ['vault_a', 'vault_b', 'vault_c'], [{ vaultId: 'vault_a' }, { vaultId: 'vault_b', currentUserId: 'person_me_b' }, { vaultId: 'vault_c' }]))
      .toMatchObject({ input: { filters: { vaultCurrentUserIds: { vault_b: 'person_me_b', vault_c: '' } } } })
    const named = withVaultCurrentUsers(args, ['vault_a', 'vault_c'], [{ vaultId: 'vault_a' }, { vaultId: 'vault_c' }]) as { input: { filters: { vaultCurrentUserIds: Record<string, string> } } }
    expect(named.input.filters.vaultCurrentUserIds).toEqual({ vault_c: '' })
  })

  it('answers a refused vault (a copy of another folder\'s vault) with its error, never the original\'s rows', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    const copied = new ReadModelUnavailableError(['vault_a'], 'This folder is a copy.')
    transport.refuseVault('vault_a', copied)
    await expect(createReadModelClient(transport).query('teamSubteamEdges', {}, 'vault_a')).rejects.toBe(copied)
    expect(service.reads()).toHaveLength(0)
  })

  it('holds the reads of a vault switching to a new id until the owner answers for it, and an aborted held read is never sent', async () => {
    const transport = createServicePortTransport()
    const service = fakePort()
    transport.attachPort(service.port)
    let confirm!: () => void
    transport.holdVault('vault_new', new Promise<void>((resolve) => { confirm = resolve }))
    const client = createReadModelClient(transport)
    const held = client.query('teamSubteamEdges', {}, 'vault_new')
    const controller = new AbortController()
    const abandoned = client.query('teamSubteamEdges', {}, ['vault_other', 'vault_new'], { signal: controller.signal })
    const other = client.query('teamSubteamEdges', {}, 'vault_other')
    await tick()
    // Only the read of another vault went out.
    expect(service.reads().map((read) => read.scope)).toEqual(['vault_other'])
    controller.abort()
    await expect(abandoned).rejects.toSatisfy(isAbortError)
    confirm()
    await tick()
    expect(service.reads().map((read) => read.scope)).toEqual(['vault_other', 'vault_new'])
    for (const read of service.reads()) service.reply({ type: 'result', id: read.id, ok: true, value: [] })
    await expect(held).resolves.toEqual([])
    await expect(other).resolves.toEqual([])
    // Released: the next read goes at once.
    void client.query('teamSubteamEdges', { again: true } as never, 'vault_new').catch(() => undefined)
    expect(service.reads()).toHaveLength(3)
  })

  /** A fake window: its own posts carry `source: target` and the app origin, like the preload's. */
  function fakeWindow() {
    const listeners = new Set<(event: MessageEvent) => void>()
    const target = {
      addEventListener: (_type: string, listener: EventListener) => { listeners.add(listener as unknown as (event: MessageEvent) => void) },
      removeEventListener: (_type: string, listener: EventListener) => { listeners.delete(listener as unknown as (event: MessageEvent) => void) },
    } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>
    const post = (data: Record<string, unknown>, port: ServicePortLike, from: { source?: unknown; origin?: string } = {}) => {
      for (const listener of [...listeners]) listener({ data, ports: [port], source: 'source' in from ? from.source : target, origin: from.origin ?? appOrigin } as unknown as MessageEvent)
    }
    return { target, post }
  }
  const appOrigin = 'poutine-app://app'

  it('takes only the port it asked for (early or late), or a reconnect after a service restart', async () => {
    const page = fakeWindow()
    const transport = createServicePortTransport()
    let answer: (value: { ok: true; portId: string; secret: string }) => void = () => undefined
    const stop = connectServicePortTransport(transport, () => new Promise((resolve) => { answer = resolve }), page.target, appOrigin)
    const own = fakePort()
    const someoneElses = fakePort()
    // Main posts the port before the connect call answers; another caller's port arrives too.
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_1', secret: 's3cret' }, own.port)
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_2', secret: 's3cret' }, someoneElses.port)
    answer({ ok: true, portId: 'window_1_1', secret: 's3cret' })
    await tick()
    expect(own.sent[0]).toEqual({ type: 'subscribe' })
    expect(someoneElses.sent).toEqual([])
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_3', secret: 's3cret' }, fakePort().port)
    expect(own.closed).toBe(false)
    const restarted = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_4', reconnect: true, secret: 's3cret' }, restarted.port)
    expect(own.closed).toBe(true)
    expect(restarted.sent[0]).toEqual({ type: 'subscribe' })
    stop()
  })

  it('ignores a port posted by a nested frame, from another origin or without the preload\'s secret (SEC-1)', async () => {
    const page = fakeWindow()
    const transport = createServicePortTransport()
    const stop = connectServicePortTransport(transport, () => Promise.resolve({ ok: true, portId: 'window_1_1', secret: 's3cret' }), page.target, appOrigin)
    await tick()
    const own = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_1', secret: 's3cret' }, own.port)
    expect(own.sent[0]).toEqual({ type: 'subscribe' })
    // A nested iframe posts to its parent: its source is the frame, its origin opaque.
    const fromFrame = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'x', reconnect: true, secret: 's3cret' }, fromFrame.port, { source: { frame: true }, origin: 'null' })
    const forgedSource = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'x', reconnect: true, secret: 's3cret' }, forgedSource.port, { source: null })
    const otherOrigin = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'x', reconnect: true, secret: 's3cret' }, otherOrigin.port, { origin: 'https://evil.example' })
    const noSecret = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'x', reconnect: true }, noSecret.port)
    const wrongSecret = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_1', reconnect: true, secret: 'guess' }, wrongSecret.port)
    for (const attacker of [fromFrame, forgedSource, otherOrigin, noSecret, wrongSecret]) expect(attacker.sent).toEqual([])
    expect(own.closed).toBe(false)
    stop()
  })

  it('attaches no port at all when the connect answer carries no secret', async () => {
    const page = fakeWindow()
    const transport = createServicePortTransport()
    const stop = connectServicePortTransport(transport, () => Promise.resolve({ ok: true, portId: 'window_1_1' }), page.target, appOrigin)
    await tick()
    const port = fakePort()
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_1' }, port.port)
    page.post({ type: 'poutine:index-service-port', portId: 'window_1_1', reconnect: true, secret: '' }, port.port)
    expect(port.sent).toEqual([])
    stop()
  })
})
