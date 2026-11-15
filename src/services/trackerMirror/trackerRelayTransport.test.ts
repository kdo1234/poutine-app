import { isRunStoppingTrackerError } from '../../domain/trackerMirror/trackerHttpError'
import { describe, expect, it, vi } from 'vitest'
import { createTrackerHttpClient } from './trackerHttp'
import { relayTrackerTransport } from './trackerRelayTransport'
import type { TrackerRelayResult } from './trackerRelayTypes'

describe('relayTrackerTransport', () => {
  it('is unavailable without the desktop relay', () => {
    expect(relayTrackerTransport('mock-x', {})).toBeNull()
  })

  it('sends site-relative requests through the relay for one connection', async () => {
    const trackerRequest = vi.fn(() => Promise.resolve<TrackerRelayResult>({ ok: true, status: 200, headers: {}, body: '{"ok":1}' }))
    const transport = relayTrackerTransport('mock-x', { trackerRequest })
    const client = createTrackerHttpClient(transport!)
    await expect(client.json({ method: 'GET', path: '/api/x', query: { a: 1 } })).resolves.toEqual({ ok: 1 })
    expect(trackerRequest).toHaveBeenCalledWith('mock-x', { method: 'GET', path: '/api/x', query: { a: 1 }, headers: { accept: 'application/json' } })
  })

  it('maps relay failures to tracker error codes', async () => {
    const results: TrackerRelayResult[] = [{ ok: false, code: 'no-credential', error: 'No token.' }]
    const transport = relayTrackerTransport('mock-x', { trackerRequest: () => Promise.resolve(results.shift() ?? { ok: false, code: 'network', error: 'down' }) })
    const client = createTrackerHttpClient(transport!, { sleep: () => Promise.resolve(), maxRetries: 1 })
    await expect(client.json({ method: 'GET', path: '/x' })).rejects.toMatchObject({ code: 'no-credential', message: 'No token.' })
    await expect(client.json({ method: 'GET', path: '/x' })).rejects.toMatchObject({ code: 'network' })
  })

  it('stops on an untrusted certificate without retrying (a run-stopping tls error)', async () => {
    const trackerRequest = vi.fn(() => Promise.resolve<TrackerRelayResult>({ ok: false, code: 'tls', error: 'The certificate of gitlab.corp.example is not trusted.' }))
    const client = createTrackerHttpClient(relayTrackerTransport('gitlab-x', { trackerRequest })!, { sleep: () => Promise.resolve() })
    const error = await client.json({ method: 'GET', path: '/api/v4/user' }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'tls', message: expect.stringContaining('not trusted') as unknown })
    expect(isRunStoppingTrackerError(error)).toBe(true)
    expect(trackerRequest).toHaveBeenCalledTimes(1)
  })
})
