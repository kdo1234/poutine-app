import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto'
import { createServer, type Http2Server, type IncomingHttpHeaders } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apnsOrigin, createApnsSender, createHttp2ApnsTransport, parseApnsAuthKey, signApnsJwt } from './apnsSender'
import { at } from '../src/test/at';

// A local mock of api.push.apple.com (cleartext HTTP/2 on loopback). Nothing here
// ever talks to Apple.
type Received = { headers: IncomingHttpHeaders; body: string }
type Reply = { status: number; body?: string }

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return { pem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), publicKey }
}

function jwtIsValid(jwt: string, publicKey: KeyObject) {
  const claimsSource = jwt.split('.')
  const [header, , ] = claimsSource
  const signature = at(claimsSource, 2)
  const claims = at(claimsSource, 1)
  return verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
}

const token = 'ab'.repeat(32)
const target = { deviceToken: token, topic: 'app.poutine.ios', environment: 'development' as const }

describe('APNs sender (L2, mock server only)', () => {
  let server: Http2Server
  let origin = ''
  let received: Received[] = []
  let replies: Reply[] = []
  const key = keyPair()
  const credentials = { keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyPem: key.pem }

  beforeEach(async () => {
    received = []
    replies = []
    server = createServer()
    server.on('stream', (stream, headers) => {
      let body = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => { body += chunk })
      stream.on('end', () => {
        received.push({ headers, body })
        const reply = replies.shift() ?? { status: 200 }
        stream.respond({ ':status': reply.status, 'apns-id': 'mock-apns-id' })
        stream.end(reply.body ?? '')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  function sender(options: { now?: () => number } = {}) {
    const transport = createHttp2ApnsTransport()
    return {
      transport,
      sender: createApnsSender({ credentials: async () => credentials, transport, originFor: () => origin, now: options.now }),
    }
  }

  it('sends a silent background push over HTTP/2 with token auth', async () => {
    const { sender: apns, transport } = sender()
    const result = await apns.sendBackgroundPush('iphone', target)
    transport.close()
    expect(result).toMatchObject({ status: 'sent', httpStatus: 200 })
    expect(received).toHaveLength(1)
    const request = at(received, 0)
    expect(request.headers[':method']).toBe('POST')
    expect(request.headers[':path']).toBe(`/3/device/${token}`)
    expect(request.headers['apns-push-type']).toBe('background')
    expect(request.headers['apns-priority']).toBe('5')
    expect(request.headers['apns-topic']).toBe('app.poutine.ios')
    expect(JSON.parse(request.body)).toEqual({ aps: { 'content-available': 1 } })
    const authorization = String(request.headers.authorization)
    expect(authorization.startsWith('bearer ')).toBe(true)
    const jwt = authorization.slice('bearer '.length)
    const claimsSource = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>)
    const [header, ] = claimsSource
    const claims = at(claimsSource, 1)
    expect(header).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' })
    expect(claims.iss).toBe('TEAM123456')
    expect(jwtIsValid(jwt, key.publicKey)).toBe(true)
  })

  it('coalesces to one push per device per 5 minutes; a test push bypasses it', async () => {
    let clock = 1_000_000
    const { sender: apns, transport } = sender({ now: () => clock })
    expect((await apns.sendBackgroundPush('iphone', target)).status).toBe('sent')
    clock += 60_000
    expect((await apns.sendBackgroundPush('iphone', target)).status).toBe('coalesced')
    expect((await apns.sendBackgroundPush('ipad', { ...target, deviceToken: 'cd'.repeat(32) })).status).toBe('sent')
    expect((await apns.sendBackgroundPush('iphone', target, { force: true })).status).toBe('sent')
    clock += 5 * 60_000
    expect((await apns.sendBackgroundPush('iphone', target)).status).toBe('sent')
    transport.close()
    expect(received).toHaveLength(4)
  })

  it('reuses the provider token, and refreshes it once when APNs says it expired', async () => {
    let clock = 1_000_000
    const { sender: apns, transport } = sender({ now: () => clock })
    await apns.sendBackgroundPush('a', target)
    clock += 10 * 60_000
    await apns.sendBackgroundPush('b', target)
    expect(at(received, 0).headers.authorization).toBe(at(received, 1).headers.authorization)

    clock += 30 * 60_000
    replies = [{ status: 403, body: JSON.stringify({ reason: 'ExpiredProviderToken' }) }, { status: 200 }]
    const result = await apns.sendBackgroundPush('c', target)
    transport.close()
    expect(result.status).toBe('sent')
    expect(received).toHaveLength(4)
    expect(at(received, 3).headers.authorization).not.toBe(at(received, 2).headers.authorization)
  })

  it('reports an unregistered token so the caller can forget it, and other failures with their reason', async () => {
    const { sender: apns, transport } = sender()
    replies = [{ status: 410, body: JSON.stringify({ reason: 'Unregistered' }) }, { status: 400, body: JSON.stringify({ reason: 'TopicDisallowed' }) }]
    expect(await apns.sendBackgroundPush('gone', target)).toMatchObject({ status: 'unregistered', httpStatus: 410, reason: 'Unregistered' })
    expect(await apns.sendBackgroundPush('bad', target, { force: true })).toMatchObject({ status: 'failed', httpStatus: 400, reason: 'TopicDisallowed' })
    transport.close()
    expect(apns.lastResult('gone')?.status).toBe('unregistered')
  })

  it('does nothing without an imported key', async () => {
    const transport = createHttp2ApnsTransport()
    const apns = createApnsSender({ credentials: async () => null, transport, originFor: () => origin })
    expect((await apns.sendBackgroundPush('iphone', target)).status).toBe('not-configured')
    transport.close()
    expect(received).toHaveLength(0)
  })
})

describe('APNs key handling', () => {
  it('accepts only a P-256 .p8 key with a 10-character key id and team id', () => {
    const { pem } = keyPair()
    expect(parseApnsAuthKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyPem: pem })).toMatchObject({ keyId: 'ABC123DEFG' })
    expect(() => parseApnsAuthKey({ keyId: 'short', teamId: 'TEAM123456', privateKeyPem: pem })).toThrow(/Key ID/)
    expect(() => parseApnsAuthKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyPem: 'not a key' })).toThrow(/\.p8/)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    expect(() => parseApnsAuthKey({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyPem: rsa })).toThrow(/P-256/)
  })

  it('signs ES256 JWTs and targets the right APNs host per environment', () => {
    const { pem, publicKey } = keyPair()
    const jwt = signApnsJwt({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyPem: pem }, 1_700_000_000)
    expect(jwtIsValid(jwt, publicKey)).toBe(true)
    expect(JSON.parse(Buffer.from(at(jwt.split('.'), 1), 'base64url').toString())).toEqual({ iss: 'TEAM123456', iat: 1_700_000_000 })
    expect(apnsOrigin('production')).toBe('https://api.push.apple.com')
    expect(apnsOrigin('development')).toBe('https://api.sandbox.push.apple.com')
  })
})
