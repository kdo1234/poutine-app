import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { allowTestServer } from '../networkGuard.ts'

/**
 * Shared request plumbing of the mock tracker servers (node: imports only, so
 * `scripts/mock-tracker-server.mjs` can run them with Node's type stripping):
 * one exchange = the parsed URL, method and JSON body, and a `send` that logs
 * the exchange and answers JSON.
 */
export type MockRequestLogEntry = { method: string; path: string; status: number; body?: unknown }

/**
 * Listens on 127.0.0.1 (port 0 picks a free one) and returns the origin. A DOM test's fetch
 * may reach it until the server closes (src/test/networkGuard.ts).
 */
export async function listenOnLoopback(server: Server, port = 0): Promise<string> {
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  server.once('close', allowTestServer(origin))
  return origin
}

/** A JSON object request body (`{}` when empty or not an object). */
export function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        const parsed = text ? JSON.parse(text) as unknown : {}
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {})
      } catch {
        resolve({})
      }
    })
  })
}

export async function mockExchange(request: IncomingMessage, response: ServerResponse, log: MockRequestLogEntry[], contentType = 'application/json') {
  const url = new URL(request.url ?? '/', 'https://mock.invalid')
  const method = request.method ?? 'GET'
  const body = method === 'POST' || method === 'PUT' ? await readJsonObject(request) : undefined
  const send = (status: number, payload?: unknown, headers: Record<string, string> = {}) => {
    log.push({ method, path: url.pathname + url.search, status, ...(body !== undefined ? { body } : {}) })
    response.writeHead(status, { 'content-type': contentType, ...headers })
    response.end(payload === undefined ? '' : JSON.stringify(payload))
  }
  return { url, method, body, send }
}
