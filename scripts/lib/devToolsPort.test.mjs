import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { devToolsPortFromLine, waitForDevToolsPort } from './devToolsPort.mjs'

describe('devToolsPortFromLine', () => {
  it.each([
    ['DevTools listening on ws://127.0.0.1:53021/devtools/browser/0b6c1f2e-6a1d-4d0e-9a51-3f1c2d4e5f60', 53021],
    ['[1234:1026/101500.123:INFO] DevTools listening on ws://localhost:9333/devtools/browser/x', 9333],
    ['DevTools listening on ws://[::1]:41000/devtools/browser/x', 41000],
    ['DevTools listening on ws://127.0.0.1:0/devtools/browser/x', null],
    ['DevTools listening on ws://127.0.0.1:70000/devtools/browser/x', null],
    ['[main] vault opened at /tmp/vault', null],
    ['', null],
  ])('%s -> %s', (line, port) => {
    expect(devToolsPortFromLine(line)).toBe(port)
  })
})

describe('waitForDevToolsPort', () => {
  it('reads the port from a line split across chunks, after other output', async () => {
    const stream = new PassThrough()
    const port = waitForDevToolsPort(stream, { timeoutMs: 5_000 })
    stream.write('[main] starting\nDevTools listen')
    stream.write('ing on ws://127.0.0.1:61')
    stream.write('234/devtools/browser/abc\n[main] ready\n')
    await expect(port).resolves.toBe(61234)
    expect(stream.listenerCount('data')).toBe(0)
  })

  it('reads a last line that has no newline when the stream ends', async () => {
    const stream = new PassThrough()
    const port = waitForDevToolsPort(stream, { timeoutMs: 5_000 })
    stream.end('DevTools listening on ws://127.0.0.1:40001/devtools/browser/abc')
    await expect(port).resolves.toBe(40001)
  })

  it('rejects when stderr ends without the line', async () => {
    const stream = new PassThrough()
    const port = waitForDevToolsPort(stream, { timeoutMs: 5_000 })
    stream.end('[main] crashed\n')
    await expect(port).rejects.toThrow('stderr ended before the DevTools listening line')
  })

  it('rejects at the deadline when the line never comes', async () => {
    const stream = new PassThrough()
    await expect(waitForDevToolsPort(stream, { timeoutMs: 20 })).rejects.toThrow('no DevTools listening line on stderr within 20 ms')
    expect(stream.listenerCount('data')).toBe(0)
  })
})
