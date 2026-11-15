import type { IncomingMessage } from 'node:http'

/** A request body over its server's limit (SJ8, D-SJ6): the server answers 413 with `message`. */
export class RequestBodyTooLargeError extends Error {
  readonly code = 'too-large'
  readonly statusCode = 413
}

/**
 * How far past the limit a refused body is still read (and dropped), so the 413 reaches the
 * client as an answer; destroying the socket mid-upload left it only ECONNRESET ("Failed to
 * fetch"). Past this the socket closes.
 */
const refusedBodyDrainFactor = 4

/**
 * The one bounded request-body reader of the app's local HTTP servers (the browser clip server
 * and the coding-agent MCP server). A body over `maxBytes` is dropped while it arrives and,
 * once it ends, rejects with RequestBodyTooLargeError(`tooLargeReason`), so the caller can still
 * reply 413 with the reason.
 */
export function readRequestBody(request: IncomingMessage, maxBytes: number, tooLargeReason: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    request.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.length
      if (total <= maxBytes) {
        chunks.push(buffer)
        return
      }
      chunks.length = 0
      if (total > maxBytes * refusedBodyDrainFactor) {
        reject(new RequestBodyTooLargeError(tooLargeReason))
        request.destroy()
      }
    })
    request.on('end', () => {
      if (total > maxBytes) reject(new RequestBodyTooLargeError(tooLargeReason))
      else resolve(Buffer.concat(chunks))
    })
    request.on('error', reject)
  })
}
