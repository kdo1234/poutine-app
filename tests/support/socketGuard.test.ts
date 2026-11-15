import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { allowSpecDial, assertNoRefusedSpecDials, takeRefusedSpecDials, installSpecSocketGuard, allowSpecPort, isSpecDialAllowed, portsOfConfig, specOfStack, whileLaunchingOwnApp } from './socketGuard'

describe('Playwright socket guard (L2049)', () => {
  it('reads the allowed ports from the config, not a list', () => {
    expect(portsOfConfig({ use: { baseURL: 'http://127.0.0.1:4273' }, webServer: { url: 'http://127.0.0.1:4273', command: 'x' } })).toEqual([4273, 4273])
    expect(portsOfConfig({ webServer: [{ command: 'x', port: 5000 }] })).toEqual([5000])
    expect(portsOfConfig({})).toEqual([])
  })
  it('allows only a loopback port the harness started', () => {
    allowSpecPort(41001)
    allowSpecDial('http://localhost:41002/v1')
    allowSpecDial('https://api.example.com:41003')
    expect(isSpecDialAllowed('127.0.0.1', 41001)).toBe(true)
    expect(isSpecDialAllowed('localhost', 41002)).toBe(true)
    expect(isSpecDialAllowed('127.0.0.1', 41004)).toBe(false)
    expect(isSpecDialAllowed('api.example.com', 41003)).toBe(false)
    expect(isSpecDialAllowed('api.example.com', 443)).toBe(false)
    expect(isSpecDialAllowed(undefined, undefined)).toBe(true)
  })
  it('names the spec from the stack', () => {
    expect(specOfStack('Error\n    at x (/r/tests/electron/main-http.e2e.ts:5:1)')).toBe('tests/electron/main-http.e2e.ts')
    expect(specOfStack('Error\n    at x (/r/tests/playwright/csp.mobile.spec.ts:5:1)')).toBe('tests/playwright/csp.mobile.spec.ts')
    expect(specOfStack('Error\n    at x (/r/node_modules/y.js:1:1)')).toContain('harness')
  })
  it('refuses a real dial to a port nobody here started, naming the target, and lets a listening server be dialed', async () => {
    installSpecSocketGuard()
    const server = net.createServer((socket) => socket.end())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise<void>((resolve, reject) => { const socket = net.connect(port, '127.0.0.1', () => { socket.end(); resolve() }); socket.on('error', reject) })
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(() => net.connect(port, '127.0.0.1')).toThrow(new RegExp(`Playwright socket guard: spec .* dialed 127\\.0\\.0\\.1:${port}`, 'u'))
  })
  it('reports a refusal at teardown even when the dial was caught', async () => {
    installSpecSocketGuard()
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise<void>((resolve) => server.close(() => resolve()))
    takeRefusedSpecDials()
    try { net.connect(port, '127.0.0.1') } catch { /* the spec swallows the refusal */ }
    expect(() => assertNoRefusedSpecDials('a swallowing spec')).toThrow(new RegExp(`"a swallowing spec" had 1 refused dial.*127\\.0\\.0\\.1:${port}`, 'su'))
    expect(() => assertNoRefusedSpecDials('next')).not.toThrow()
  })
  it('lets any loopback port pass during a spec-owned app launch, refuses other hosts, and restores after a return or a throw', async () => {
    expect(isSpecDialAllowed('127.0.0.1', 41999)).toBe(false)
    await whileLaunchingOwnApp(async () => {
      expect(isSpecDialAllowed('127.0.0.1', 41999)).toBe(true)
      expect(isSpecDialAllowed('localhost', 41998)).toBe(true)
      expect(isSpecDialAllowed('example.com', 41999)).toBe(false)
      expect(isSpecDialAllowed('10.0.0.5', 41999)).toBe(false)
    })
    expect(isSpecDialAllowed('127.0.0.1', 41999)).toBe(false)
    await expect(whileLaunchingOwnApp(async () => { throw new Error('launch failed') })).rejects.toThrow('launch failed')
    expect(isSpecDialAllowed('127.0.0.1', 41999)).toBe(false)
  })
})
