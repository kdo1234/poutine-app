import { describe, expect, it } from 'vitest'
import { createMainIndexReader, servicePortFromMainPort, type MainMessagePort } from './mainIndexReader'

/** A MessagePortMain stand-in whose far end answers every read like the index service. */
function fakeServicePort(answer: (message: Record<string, unknown>) => unknown) {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const sent: Array<Record<string, unknown>> = []
  const port: MainMessagePort & { closed: boolean } = {
    closed: false,
    postMessage(message) {
      const request = message as Record<string, unknown>
      sent.push(request)
      if (request.type !== 'read') return
      queueMicrotask(() => {
        for (const listener of listeners) listener({ data: { type: 'result', id: request.id, ok: true, value: answer(request) } })
      })
    },
    on(_event, listener) { listeners.add(listener) },
    off(_event, listener) { listeners.delete(listener) },
    start() {},
    close() { this.closed = true },
  }
  return { port, sent, listeners }
}

describe('main index reader (READ-1)', () => {
  it('asks the index service a registered read-model operation over its own port', async () => {
    const service = fakeServicePort((request) => (request.op === 'personCandidatesByIds' ? [{ id: 'person_susie' }] : null))
    let connects = 0
    const reader = createMainIndexReader({ connect: () => { connects += 1; return servicePortFromMainPort(service.port) } })

    await expect(reader.query('personCandidatesByIds', { ids: ['person_susie'] }, 'vault_1')).resolves.toEqual([{ id: 'person_susie' }])
    await reader.query('personCandidatesByIds', { ids: ['person_susie'] }, 'vault_1')

    expect(connects).toBe(1)
    expect(service.sent.filter((message) => message.type === 'read')[0]).toMatchObject({ op: 'personCandidatesByIds', args: { ids: ['person_susie'] }, scope: 'vault_1' })
  })

  it('a port listener removed through the adapter stops receiving', () => {
    const service = fakeServicePort(() => null)
    const port = servicePortFromMainPort(service.port)
    const listener = () => undefined
    port.addEventListener('message', listener)
    expect(service.listeners.size).toBe(1)
    port.removeEventListener('message', listener)
    expect(service.listeners.size).toBe(0)
  })
})
