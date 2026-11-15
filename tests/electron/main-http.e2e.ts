import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { hermeticSettings, launchPoutine, removeTempRoot } from './electronHarness'

// Main's own HTTP clients go through Chromium's stack (electron/fetchOnlySession.ts), so a
// corporate proxy/PAC and a company CA in the keychain apply. This drives the model-provider
// relay in the real app: a streamed POST with a body, and a redirect it must not follow.

type Seen = { method: string; path: string; body: string; authorization: string | undefined }

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = ''
    request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    request.on('end', () => resolve(body))
  })
}

async function startProvider(seen: Seen[]): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      seen.push({ method: request.method ?? '', path: request.url ?? '', body, authorization: request.headers.authorization })
      if (request.url === '/v1/moved') {
        response.writeHead(302, { location: '/v1/chat/completions' })
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: first\n\n')
      setTimeout(() => response.end('data: second\n\n'), 50)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test('the model-provider relay streams a POST through Chromium\'s stack and does not follow a redirect', async () => {
  const seen: Seen[] = []
  const provider = await startProvider(seen)
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const userData = join(root, 'profile', 'userData')
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), `${JSON.stringify({ ...hermeticSettings, e2eModel: { provider: 'openaiCompatible', baseUrl: `${provider.origin}/v1` } }, null, 2)}\n`)
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const result = await app.page.evaluate(async (origin) => {
      const bridge = (window as unknown as { poutineBridge: {
        providerRequestStart: (request: unknown) => Promise<{ ok: boolean; status?: number; headers?: Record<string, string>; code?: string; error?: string }>
        onProviderEvent: (callback: (event: { requestId: string; type: string; chunk?: Uint8Array; error?: string }) => void) => () => void
      } }).poutineBridge
      const streamed = await new Promise<{ head: unknown; text: string; end: string }>((resolve) => {
        let text = ''
        let head: unknown = null
        const decoder = new TextDecoder()
        const stop = bridge.onProviderEvent((event) => {
          if (event.requestId !== 'stream') return
          if (event.type === 'chunk' && event.chunk) text += decoder.decode(event.chunk, { stream: true })
          if (event.type === 'end' || event.type === 'error') {
            stop()
            resolve({ head, text, end: event.type === 'error' ? `error: ${event.error}` : 'end' })
          }
        })
        void bridge.providerRequestStart({
          requestId: 'stream',
          provider: 'openaiCompatible',
          url: `${origin}/v1/chat/completions`,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"model":"m","stream":true}',
        }).then((answer) => { head = answer })
      })
      const moved = await bridge.providerRequestStart({ requestId: 'moved', provider: 'openaiCompatible', url: `${origin}/v1/moved`, method: 'POST', body: '{}' })
      return { streamed, moved }
    }, provider.origin)

    expect(result.streamed.end).toBe('end')
    expect(result.streamed.text).toBe('data: first\n\ndata: second\n\n')
    expect(result.streamed.head).toMatchObject({ ok: true, status: 200 })
    expect(result.moved).toMatchObject({ ok: false, code: 'connection' })
    // The POST body arrived whole, and the redirect's target was never requested.
    expect(seen.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: 'POST', path: '/v1/chat/completions', body: '{"model":"m","stream":true}' },
      { method: 'POST', path: '/v1/moved', body: '{}' },
    ])
  } finally {
    await app.close()
    provider.server.close()
    removeTempRoot(app)
  }
})
