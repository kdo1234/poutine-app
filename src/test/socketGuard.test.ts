// @vitest-environment node
import net from 'node:net'
import http from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { allowSocketDial, installRefusedDialNaming, takeRefusedSocketDials } from './socketGuard'

describe('a copy of the guard module a resetModules loaded', async () => {
  vi.resetModules()
  const copy = await import('./socketGuard')
  copy.installSocketGuard()

  it('is the same guard, so an opt-in through it reaches every dial check', async () => {
    copy.allowSocketDial('127.0.0.1:1')
    const socket = net.connect(1, '127.0.0.1')
    await new Promise((resolve) => socket.once('error', resolve))
    expect(takeRefusedSocketDials()).toEqual([])
  })
})

describe('the test socket guard (NET-GUARD)', () => {
  it('refuses a dial to a port nobody here listens on, naming the address and the test', () => {
    expect(() => net.connect(3000, '127.0.0.1')).toThrow(/Unexpected network dial to 127\.0\.0\.1:3000 in test "the test socket guard \(NET-GUARD\) > refuses a dial/u)
    expect(takeRefusedSocketDials()).toEqual([expect.stringMatching(/^127\.0\.0\.1:3000 \(dialed during "the test socket guard \(NET-GUARD\) > refuses a dial to a port nobody here listens on, naming the address and the test" from .*socketGuard\.test\.ts/u)])
  })

  it('refuses an http request and a remote host', () => {
    expect(() => http.get('http://127.0.0.1:3000/x')).toThrow('127.0.0.1:3000')
    expect(() => net.connect({ host: 'example.test', port: 443 })).toThrow('example.test:443')
    expect(takeRefusedSocketDials()).toHaveLength(2)
  })

  it('allows a server the test started on an ephemeral port', async () => {
    const server = http.createServer((_req, res) => res.end('ok'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as net.AddressInfo
      const body = await new Promise<string>((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/`, (res) => {
          let data = ''
          res.on('data', (chunk) => { data += chunk })
          res.on('end', () => resolve(data))
        }).on('error', reject)
      })
      expect(body).toBe('ok')
    } finally {
      server.close()
    }
  })

  it('refuses a dial to the port of a server that has closed', async () => {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(() => net.connect(port, '127.0.0.1')).toThrow(`127.0.0.1:${port}`)
    takeRefusedSocketDials()
  })

  it('allows an explicit opt-in, for that test only', async () => {
    allowSocketDial('127.0.0.1:1')
    const socket = net.connect(1, '127.0.0.1')
    await new Promise((resolve) => socket.once('error', resolve))
    expect(takeRefusedSocketDials()).toEqual([])
  })

  it('does not carry the opt-in to the next test', () => {
    expect(() => net.connect(1, '127.0.0.1')).toThrow('127.0.0.1:1')
    takeRefusedSocketDials()
  })

  it('names the file and test behind an ECONNREFUSED :3000 text', () => {
    const lines: string[] = []
    installRefusedDialNaming((line) => lines.push(line))
    process.stderr.write('Error: connect ECONNREFUSED 127.0.0.1:3000\n')
    process.stderr.write('Error: connect ECONNREFUSED 127.0.0.1:4000\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('socketGuard.test.ts > ')
    expect(lines[0]).toContain('names the file and test behind')
  })
})
