import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { takeRefusedSpecDials } from '../support/socketGuard'
import { expect, test } from './electronTest'

// Fixture spec for the Playwright socket guard (tests/support/socketGuard.ts, ledger L2049): a spec
// may dial a server it started, and a dial to any other port is refused naming this spec.
const dial = (port: number) => new Promise<number>((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path: '/' }, (response) => { response.resume(); resolve(response.statusCode ?? 0) })
  req.on('error', reject)
  req.end()
})

test('a dial to a port the harness did not start is refused, a started server is served', async () => {
  const started = createServer((_request, response) => response.end('ok'))
  const other = createServer((_request, response) => response.end('other'))
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve))
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
  try {
    expect(await dial((started.address() as AddressInfo).port)).toBe(200)
    // `other` is listening, so it is allowed too; a port nobody here started is not.
    const stranger = createServer()
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve))
    const strangerPort = (stranger.address() as AddressInfo).port
    await new Promise<void>((resolve) => stranger.close(() => resolve()))
    await expect(dial(strangerPort)).rejects.toThrow(/Playwright socket guard: spec tests\/electron\/socket-guard\.e2e\.ts dialed 127\.0\.0\.1:\d+/u)
    await expect(dial(80)).rejects.toThrow(/Playwright socket guard.*dialed 127\.0\.0\.1:80/u)
    // Both refusals were planted: the teardown check would fail the test for them, so the spec takes them here.
    expect(takeRefusedSpecDials()).toHaveLength(2)
  } finally {
    await new Promise<void>((resolve) => started.close(() => resolve()))
    await new Promise<void>((resolve) => other.close(() => resolve()))
  }
})
