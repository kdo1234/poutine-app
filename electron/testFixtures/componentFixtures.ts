/**
 * Test fixtures for the component owner (electron/components/): a loopback fixture
 * server that serves npm-, PyPI-simple-, Hugging Face-, generic- and Docker-shaped
 * paths from a route table and records every request, and an AI10-style network
 * guard: a fetch that refuses every host but loopback, so no test can reach a real
 * registry. Temp profiles only; nothing is installed on the real Mac.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isStrictLoopbackUrl } from '../../src/domain/loopbackUrl'
import { abortedRequestFinished } from '../../src/test/eventWaits'
import type { ComponentFetch } from '../components/componentInstaller'

export type FixtureRoute =
  | { body: Buffer | string; status?: number; headers?: Record<string, string>; trickleMs?: number }
  | { redirect: string; status?: number }
  | ((request: { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }) => { status: number; body?: Buffer | string; headers?: Record<string, string> })

type RecordedRequest = { method: string; url: string; headers: IncomingHttpHeaders; bodyBytes: number }

function listen(server: Server) {
  return new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

export async function startComponentFixtureServer(routes: Record<string, FixtureRoute> = {}) {
  const requests: RecordedRequest[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      const method = request.method ?? 'GET'
      const url = request.url ?? '/'
      requests.push({ method, url, headers: request.headers, bodyBytes: body.length })
      const route = routes[`${method} ${url}`] ?? routes[url]
      if (!route) {
        response.writeHead(404).end('missing')
        return
      }
      if (typeof route === 'function') {
        const answer = route({ method, url, headers: request.headers, body })
        response.writeHead(answer.status, answer.headers ?? {}).end(answer.body ?? '')
        return
      }
      if ('redirect' in route) {
        response.writeHead(route.status ?? 302, { location: route.redirect }).end()
        return
      }
      const bytes = Buffer.isBuffer(route.body) ? route.body : Buffer.from(route.body)
      response.writeHead(route.status ?? 200, { 'content-length': String(bytes.length), ...route.headers })
      if (method === 'HEAD') {
        response.end()
        return
      }
      if (!route.trickleMs) {
        response.end(bytes)
        return
      }
      // Trickle the body so a cancel can land mid-download.
      let offset = 0
      const timer = setInterval(() => {
        if (response.destroyed) return clearInterval(timer)
        response.write(bytes.subarray(offset, offset + 4096))
        offset += 4096
        if (offset >= bytes.length) {
          clearInterval(timer)
          response.end()
        }
      }, route.trickleMs)
    })
  })
  const port = await listen(server)
  return {
    routes,
    requests,
    /** The server under 127.0.0.1. */
    origin: `http://127.0.0.1:${port}`,
    /** The same server under another host name: a different origin for cross-host redirects. */
    otherOrigin: `http://localhost:${port}`,
    /** A stalled download's aborted request finishes while the server still listens. */
    close: async () => {
      await abortedRequestFinished()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** AI10-style network guard: loopback only; any other host is refused before a socket opens. */
export const guardedFetch: ComponentFetch = (url, init) => {
  if (!isStrictLoopbackUrl(url)) return Promise.reject(new Error(`network guard: refused ${new URL(url).host}`))
  return fetch(url, init)
}
