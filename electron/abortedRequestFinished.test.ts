import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { abortedRequestFinished } from '../src/test/eventWaits'
import { takeRefusedSocketDials } from '../src/test/socketGuard'

function turn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => {
      setTimeout(resolve, 0)
    })
  })
}

describe('an aborted fetch finished while its server still listens', () => {
  it('redials before the server closes, so the next test is not blamed', async () => {
    const server = createServer((req, res) => {
      if (req.method === 'GET') return
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const url = `http://127.0.0.1:${port}/mcp`
    const stop = new AbortController()
    const hanging = fetch(url, { method: 'GET', headers: { accept: 'text/event-stream' }, signal: stop.signal })
    hanging.catch(() => undefined)
    const posted = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    })
    await posted.text()
    stop.abort()
    await abortedRequestFinished()
    server.close()
    server.closeAllConnections()
    await turn()
    await turn()
    expect(takeRefusedSocketDials()).toEqual([])
  })
})
