import { describe, expect, it } from 'vitest'
import { boundBrowserClipPort, browserClipPortFor, defaultBrowserClipPort, listenBrowserClipServer, readBrowserClipPairingCode } from './browserClipPort'

describe('the browser clip server port', () => {
  const env = { POUTINE_CLIP_SERVER_PORT: '50123' }
  it.each([
    { name: 'npm run dev on the real profile (not packaged) still binds 48735', env: {}, isTemporaryProfile: false, expected: 48735 },
    { name: 'real profile: the extension default, whatever the environment says', env, isTemporaryProfile: false, expected: defaultBrowserClipPort },
    { name: 'real profile without the variable', env: {}, isTemporaryProfile: false, expected: 48735 },
        { name: 'temporary (dev:temp, e2e) without the variable: no clipper', env: {}, isTemporaryProfile: true, expected: null },
    { name: 'temporary with the variable: its own port', env, isTemporaryProfile: true, expected: 50123 },
    { name: 'temporary with port 0: the OS picks', env: { POUTINE_CLIP_SERVER_PORT: '0' }, isTemporaryProfile: true, expected: 0 },
  ])('$name', ({ name: _name, expected, ...options }) => {
    expect(browserClipPortFor(options)).toBe(expected)
  })

  it('rejects a malformed port', () => {
    expect(() => browserClipPortFor({ env: { POUTINE_CLIP_SERVER_PORT: 'nope' }, isTemporaryProfile: true })).toThrow(/port number/u)
    expect(() => browserClipPortFor({ env: { POUTINE_CLIP_SERVER_PORT: '70000' }, isTemporaryProfile: true })).toThrow(/port number/u)
  })
})

describe('a server asked for port 0', () => {
  it('reports the real port it bound, and null before it listens', async () => {
    const { createServer } = await import('node:http')
    const server = createServer((_request, response) => response.end('ok'))
    expect(boundBrowserClipPort(server)).toBeNull()
    const listening = new Promise<void>((resolve) => server.once('listening', resolve))
    listenBrowserClipServer(server, 0, { onDeferred: () => { throw new Error('deferred') }, onError: (error) => { throw error } })
    await listening
    const port = boundBrowserClipPort(server)
    expect(port).toBeGreaterThan(0)
    const body = await (await fetch(`http://127.0.0.1:${port}/`)).text()
    expect(body).toBe('ok')
    await new Promise((resolve) => server.close(resolve))
  })
})

describe('a second instance on the clipper port', () => {
  it('defers quietly to the first and leaves its server running', async () => {
    const { createServer } = await import('node:http')
    const first = createServer((_request, response) => response.end('first'))
    await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve))
    const port = (first.address() as { port: number }).port
    const second = createServer()
    const outcome = await new Promise<string>((resolve) => {
      listenBrowserClipServer(second, port, { onDeferred: () => resolve('deferred'), onError: (error) => resolve(`error ${error.message}`) })
    })
    expect(outcome).toBe('deferred')
    expect(second.listening).toBe(false)
    const reply = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text())
    expect(reply).toBe('first')
    first.close()
  })

  it('reports a listen error other than a busy port', () => {
    const errors: string[] = []
    const server = { once: (_: 'error', handler: (e: NodeJS.ErrnoException) => void) => handler(Object.assign(new Error('denied'), { code: 'EACCES' })), listen: () => undefined }
    listenBrowserClipServer(server, 1, { onDeferred: () => errors.push('deferred'), onError: (e) => errors.push(e.message) })
    expect(errors).toEqual(['denied'])
  })
})

describe('the pairing code read for Settings', () => {
  it('is the code, blank when the read never answers, and a failed read rejects', async () => {
    expect(await readBrowserClipPairingCode(async () => 'abc', 20)).toBe('abc')
    await expect(readBrowserClipPairingCode(async () => { throw new Error('no keychain') }, 20)).rejects.toThrow('no keychain')
    expect(await readBrowserClipPairingCode(() => new Promise<string>(() => undefined), 20)).toBe('')
  })
})
