import { request as httpRequest } from 'node:http'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeModelHosts, claudeUpstreamAddress, claudeUpstreamProxy, startClaudeConnectProxy, type ClaudeHostLookup } from './claudeConnectProxy'

function readUntilEnd(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(payload)
    })
    let data = ''
    socket.on('data', (chunk) => { data += chunk.toString() })
    socket.on('end', () => resolve(data))
    socket.on('error', reject)
  })
}

/** A company proxy stand-in: records each CONNECT head, answers `status`, then echoes the tunnel's bytes. */
async function startUpstreamProxy(status: number): Promise<{ port: number; heads: string[]; close: () => Promise<void> }> {
  const heads: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    let head = ''
    const onData = (chunk: Buffer) => {
      head += chunk.toString('latin1')
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      socket.off('data', onData)
      heads.push(head.slice(0, end))
      if (status !== 200) {
        socket.end(`HTTP/1.1 ${status} Refused\r\n\r\n`)
        return
      }
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.on('data', (data) => socket.write(data))
    }
    socket.on('data', onData)
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    heads,
    close: () => new Promise((done) => {
      for (const socket of sockets) socket.destroy()
      server.close(() => done())
    }),
  }
}

/** Sends a CONNECT, then `ping` once the tunnel is up; resolves with everything read until `ping` comes back or the socket ends. */
function tunnelPing(port: number, authority: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`))
    let data = ''
    let pinged = false
    socket.on('data', (chunk) => {
      data += chunk.toString()
      if (!pinged && data.includes('\r\n\r\n') && data.startsWith('HTTP/1.1 200')) {
        pinged = true
        socket.write('ping')
      }
      if (data.endsWith('ping')) {
        socket.destroy()
        resolve(data)
      }
    })
    socket.on('end', () => resolve(data))
    socket.on('error', reject)
  })
}

describe('Claude Code CONNECT proxy (SEC-3)', () => {
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()))
  })

  it('names the default model host and an https base URL, never loopback or plain http', async () => {
    expect(await claudeModelHosts({})).toEqual(['api.anthropic.com'])
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://API.Example.test/v1' })).toEqual(['api.anthropic.com', 'api.example.test'])
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'http://api.example.test' })).toEqual(['api.anthropic.com'])
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://127.0.0.1:8443' })).toEqual(['api.anthropic.com'])
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://api.example.test:8443' })).toEqual(['api.anthropic.com'])
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'not a url' })).toEqual(['api.anthropic.com'])
  })

  it('does not add loopback, link-local, or unspecified hosts, or a name that resolves only to them', async () => {
    const unreachable: ClaudeHostLookup = () => Promise.reject(new Error('lookup should not run for a literal'))
    for (const host of ['127.0.0.2', '127.1', '169.254.169.254', '0.0.0.0', '[::1]', '[::ffff:127.0.0.1]', '[fe80::1]']) {
      expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: `https://${host}` }, unreachable), host).toEqual(['api.anthropic.com'])
    }
    const onlyLoopback: ClaudeHostLookup = async () => [{ address: '127.0.0.2', family: 4 }]
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://only-loopback.test' }, onlyLoopback)).toEqual(['api.anthropic.com'])
    const mixed: ClaudeHostLookup = async () => [{ address: '127.0.0.2', family: 4 }, { address: '203.0.113.5', family: 4 }]
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://mixed.test' }, mixed)).toEqual(['api.anthropic.com', 'mixed.test'])
    expect(await claudeUpstreamAddress('127.0.0.2', unreachable)).toBeNull()
    expect(await claudeUpstreamAddress('127.1', unreachable)).toBeNull()
    expect(await claudeUpstreamAddress('only-loopback.test', onlyLoopback, true)).toBeNull()
    expect(await claudeUpstreamAddress('mixed.test', mixed)).toBe('203.0.113.5')
  })

  it('adds a base URL host on a private address (a company gateway), but holds every other host to the private rule', async () => {
    const unreachable: ClaudeHostLookup = () => Promise.reject(new Error('lookup should not run for a literal'))
    for (const host of ['10.1.2.3', '192.168.1.9', '172.16.0.4']) {
      expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: `https://${host}` }, unreachable), host).toEqual([host, 'api.anthropic.com'])
    }
    const onlyPrivate: ClaudeHostLookup = async () => [{ address: '10.1.2.3', family: 4 }]
    expect(await claudeModelHosts({ ANTHROPIC_BASE_URL: 'https://gateway.corp.test' }, onlyPrivate)).toEqual(['api.anthropic.com', 'gateway.corp.test'])
    expect(await claudeUpstreamAddress('gateway.corp.test', onlyPrivate, true)).toBe('10.1.2.3')
    expect(await claudeUpstreamAddress('gateway.corp.test', onlyPrivate)).toBeNull()
    // The default host never goes to a private address, even when DNS says so.
    const proxy = await startClaudeConnectProxy(['api.anthropic.com'], onlyPrivate)
    closers.push(proxy.close)
    expect(await readUntilEnd(proxy.port, 'CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\n\r\n')).toMatch(/403 Forbidden/u)
  })

  it('answers 405 to an ordinary request and 403 to a CONNECT that is not an allowlisted host on 443', async () => {
    const proxy = await startClaudeConnectProxy(['api.anthropic.com'])
    closers.push(proxy.close)
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: '/' }, (response) => {
        resolve(response.statusCode ?? 0)
        response.resume()
      })
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(405)
    expect(await readUntilEnd(proxy.port, 'CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    expect(await readUntilEnd(proxy.port, 'CONNECT api.anthropic.com:80 HTTP/1.1\r\nHost: api.anthropic.com:80\r\n\r\n')).toMatch(/403 Forbidden/u)
  })

  it('refuses a CONNECT to 127.0.0.2:443 without opening that address', async () => {
    const proxy = await startClaudeConnectProxy(['127.0.0.2', '127.1', 'api.anthropic.com'])
    closers.push(proxy.close)
    expect(await readUntilEnd(proxy.port, 'CONNECT 127.0.0.2:443 HTTP/1.1\r\nHost: 127.0.0.2:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    expect(await readUntilEnd(proxy.port, 'CONNECT 127.1:443 HTTP/1.1\r\nHost: 127.1:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    let lookedUp = false
    const onlyLoopback: ClaudeHostLookup = async () => {
      lookedUp = true
      return [{ address: '127.0.0.2', family: 4 }]
    }
    const named = await startClaudeConnectProxy(['only-private.test'], onlyLoopback)
    closers.push(named.close)
    expect(await readUntilEnd(named.port, 'CONNECT only-private.test:443 HTTP/1.1\r\nHost: only-private.test:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    expect(lookedUp).toBe(true)
  })

  it('reads the company proxy from the run environment, and NO_PROXY', () => {
    expect(claudeUpstreamProxy({})).toBeNull()
    expect(claudeUpstreamProxy({ HTTPS_PROXY: 'socks5://proxy.corp.test:1080' })).toBeNull()
    expect(claudeUpstreamProxy({ HTTPS_PROXY: 'http://proxy.corp.test:8080', NO_PROXY: '*' })).toBeNull()
    const upstream = claudeUpstreamProxy({ https_proxy: 'http://proxy.corp.test:8080', NO_PROXY: 'localhost, .corp.test' })
    expect(upstream?.url.host).toBe('proxy.corp.test:8080')
    expect(upstream?.noProxy).toEqual(['localhost', '.corp.test'])
  })

  it('tunnels through the company proxy when one is named, without resolving the host itself', async () => {
    const company = await startUpstreamProxy(200)
    closers.push(company.close)
    const noDns: ClaudeHostLookup = () => Promise.reject(new Error('ENOTFOUND: only the proxy resolves names here'))
    const proxy = await startClaudeConnectProxy(['api.anthropic.com'], noDns, claudeUpstreamProxy({ HTTPS_PROXY: `http://user:p%40ss@127.0.0.1:${company.port}` }))
    closers.push(proxy.close)
    const answer = await tunnelPing(proxy.port, 'api.anthropic.com:443')
    expect(answer).toMatch(/^HTTP\/1\.1 200 Connection Established\r\n\r\nping$/u)
    expect(company.heads).toHaveLength(1)
    expect(company.heads[0]).toMatch(/^CONNECT api\.anthropic\.com:443 HTTP\/1\.1\r\n/u)
    expect(company.heads[0]).toContain(`Proxy-Authorization: Basic ${Buffer.from('user:p@ss').toString('base64')}`)
    // The allowlist still applies before anything goes to the company proxy.
    expect(await readUntilEnd(proxy.port, 'CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    expect(company.heads).toHaveLength(1)
  })

  it('answers 502 when the company proxy refuses the tunnel, and refuses a name that resolves only to loopback', async () => {
    const company = await startUpstreamProxy(407)
    closers.push(company.close)
    const proxy = await startClaudeConnectProxy(['api.anthropic.com'], () => Promise.reject(new Error('no DNS')), claudeUpstreamProxy({ HTTPS_PROXY: `http://127.0.0.1:${company.port}` }))
    closers.push(proxy.close)
    expect(await tunnelPing(proxy.port, 'api.anthropic.com:443')).toMatch(/^HTTP\/1\.1 502 Bad Gateway/u)
    const loopbackDns: ClaudeHostLookup = async () => [{ address: '127.0.0.1', family: 4 }]
    const named = await startClaudeConnectProxy(['gateway.corp.test'], loopbackDns, claudeUpstreamProxy({ HTTPS_PROXY: `http://127.0.0.1:${company.port}` }))
    closers.push(named.close)
    expect(await readUntilEnd(named.port, 'CONNECT gateway.corp.test:443 HTTP/1.1\r\nHost: gateway.corp.test:443\r\n\r\n')).toMatch(/403 Forbidden/u)
    expect(company.heads).toHaveLength(1)
  })
})
