// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pairedOllamaFetch } from './pairedOllamaRelay'
import { pairedOllamaBaseUrl, pairedOllamaDeviceId, parsePairedOllamaUrl } from '../domain/pairedOllama'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

afterEach(() => initPlatformApi(null as never))

describe('paired Ollama URLs', () => {
  it.each([
    ['mac_alex', '/api/chat'],
    ['id with/odd:chars', '/api/tags'],
    ['plain', ''],
  ])('round-trip device %s and path %s', (deviceId, path) => {
    expect(parsePairedOllamaUrl(`${pairedOllamaBaseUrl(deviceId)}${path}`)).toEqual({ deviceId, path })
  })

  it.each(['http://192.168.1.20:11434', 'http://127.0.0.1:11434/api/tags', 'poutine-paired-ollama://', undefined])(
    'names no paired device for %s', (url) => {
      expect(pairedOllamaDeviceId(url)).toBeNull()
    })
})

type ReplyEvent = { requestId: string; status?: number; index?: number; data?: string }
type RelayRequest = { requestId: string; deviceId: string; method: string; path: string; body?: string }

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')

/** A native relay double: the test drives its reply events and decides when the call ends. */
function heldRelay() {
  let onReply: (event: ReplyEvent) => void = () => undefined
  let finish: (result: { status: number; pieces: number }) => void = () => undefined
  let fail: (error: Error) => void = () => undefined
  const requests: RelayRequest[] = []
  const cancelPairedOllamaRequest = vi.fn((requestId: string) => {
    fail(new Error('cancelled'))
    return Promise.resolve(void requestId)
  })
  const pairedOllamaRequest = vi.fn((request: RelayRequest, listener: (event: ReplyEvent) => void) => {
    requests.push(request)
    onReply = listener
    return new Promise<{ status: number; pieces: number }>((resolve, reject) => { finish = resolve; fail = reject })
  })
  initPlatformApi(testPlatformApi({ pairedOllamaRequest, cancelPairedOllamaRequest }))
  const id = () => requests[0]?.requestId ?? ''
  return {
    requests,
    cancelPairedOllamaRequest,
    status: (status: number) => onReply({ requestId: id(), status }),
    piece: (index: number, text: string) => onReply({ requestId: id(), index, data: b64(text) }),
    end: (status: number, pieces: number) => finish({ status, pieces }),
  }
}

describe('pairedOllamaFetch', () => {
  it('sends the call through the native relay and streams its reply as it arrives', async () => {
    const relay = heldRelay()
    const pending = pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/chat`, { method: 'post', body: '{"model":"m"}' })
    expect(relay.requests).toEqual([{ requestId: expect.any(String), deviceId: 'mac_alex', method: 'POST', path: '/api/chat', body: '{"model":"m"}' }])
    relay.status(200)
    const response = await pending
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    relay.piece(0, '{"message":{"content":"h')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"message":{"content":"h')
    relay.piece(1, 'i"},"done":true}\n')
    relay.end(200, 2)
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('i"},"done":true}\n')
    expect((await reader.read()).done).toBe(true)
  })

  it('passes a refusal status through (sharing off on the Mac)', async () => {
    const relay = heldRelay()
    const pending = pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/tags`)
    relay.status(403)
    relay.piece(0, '{"error":"Ollama sharing is off on this device."}')
    relay.end(403, 1)
    const response = await pending
    expect(response.ok).toBe(false)
    expect(await response.text()).toContain('sharing is off')
  })

  it('fails a reply that ended with pieces missing', async () => {
    const relay = heldRelay()
    const pending = pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/chat`, { method: 'POST', body: '{}' })
    relay.status(200)
    relay.piece(0, 'a')
    relay.end(200, 2)
    await expect((await pending).text()).rejects.toThrow(/incomplete/)
  })

  it.each([
    ['before the status', false],
    ['while the reply streams', true],
  ])('cancels the native call when aborted %s', async (_label, afterStatus) => {
    const relay = heldRelay()
    const controller = new AbortController()
    const pending = pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/chat`, { method: 'POST', body: '{}', signal: controller.signal })
    if (afterStatus) {
      relay.status(200)
      const response = await pending
      controller.abort()
      await expect(response.text()).rejects.toMatchObject({ name: 'AbortError' })
    } else {
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    }
    expect(relay.cancelPairedOllamaRequest).toHaveBeenCalledWith(at(relay.requests, 0).requestId)
  })

  it('cancels the native call when the reader stops reading', async () => {
    const relay = heldRelay()
    const pending = pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/chat`, { method: 'POST', body: '{}' })
    relay.status(200)
    await (await pending).body!.cancel()
    expect(relay.cancelPairedOllamaRequest).toHaveBeenCalledWith(at(relay.requests, 0).requestId)
  })

  it('fails clearly where no LAN relay exists (desktop, tests)', async () => {
    await expect(pairedOllamaFetch(`${pairedOllamaBaseUrl('mac_alex')}/api/tags`)).rejects.toThrow(/cannot reach a paired Mac/)
  })
})
