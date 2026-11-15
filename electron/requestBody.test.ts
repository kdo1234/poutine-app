import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { RequestBodyTooLargeError, readRequestBody } from './requestBody'

let server: Server | null = null

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined))
  server = null
})

/** A server that answers like the clip server: 200 with the body's size, 413 with the reason. */
async function serve(maxBytes: number) {
  server = createServer((request, response) => {
    readRequestBody(request, maxBytes, 'This clip is too large.').then((body) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, bytes: body.length }))
    }, (error: unknown) => {
      const status = error instanceof RequestBodyTooLargeError ? error.statusCode : 500
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : 'failed' }))
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`
}

describe('readRequestBody (SJ8, D-SJ6)', () => {
  it('reads a body within the limit', async () => {
    const url = await serve(1024)
    const response = await fetch(url, { method: 'POST', body: 'x'.repeat(1024) })
    expect(await response.json()).toEqual({ ok: true, bytes: 1024 })
  })

  it('answers a body over the limit with 413 and the reason, never a reset connection', async () => {
    const url = await serve(64 * 1024)
    const response = await fetch(url, { method: 'POST', body: 'x'.repeat(200 * 1024) })
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ ok: false, reason: 'This clip is too large.' })
  })
})
