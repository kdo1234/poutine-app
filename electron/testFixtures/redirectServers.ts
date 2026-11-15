/**
 * Two loopback HTTP servers for redirect tests (SEC-4): `redirector` answers
 * every request with a 307 to `target`, and `target` records the headers it
 * receives. A keyed relay must never deliver its key to `target`.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

function listen(server: Server) {
  return new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

export async function startRedirectServers() {
  const received: IncomingHttpHeaders[] = []
  const target = createServer((request, response) => {
    received.push(request.headers)
    request.resume()
    response.end('{}')
  })
  const targetPort = await listen(target)
  const redirector = createServer((request, response) => {
    request.resume()
    // A different origin (host name), so a fetch that follows treats it as cross-origin.
    response.writeHead(307, { location: `http://localhost:${targetPort}${request.url ?? '/'}` })
    response.end()
  })
  const redirectorPort = await listen(redirector)
  return {
    redirectorOrigin: `http://127.0.0.1:${redirectorPort}`,
    received,
    close: () => Promise.all([target, redirector].map((server) => new Promise<void>((resolve) => server.close(() => resolve())))),
  }
}
