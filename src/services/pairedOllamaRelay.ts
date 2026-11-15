/**
 * The fetch for a paired Mac's Ollama (src/domain/pairedOllama.ts): the request goes to the
 * native LAN relay (PlatformApi.pairedOllamaRequest → PoutineLanSync.ollamaRequest), which
 * seals it under the pairing keys and the Mac answers from its own 127.0.0.1 Ollama. The
 * reply streams back as numbered pieces and is read as a standard streaming Response, so a
 * long generation shows as it is produced. An abort, or the reader cancelling the body,
 * cancels the native call, and the Mac stops its local request.
 */
import { parsePairedOllamaUrl } from '../domain/pairedOllama'
import { base64ToBytes } from '../platform/base64Bytes'
import type { PairedOllamaReplyEvent } from '../platform/platformApiTypes'
import { platformApi } from '../platform/platformApi'
import { abortError } from '../domain/errors'

export async function pairedOllamaFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const target = parsePairedOllamaUrl(url)
  if (!target) throw new Error(`Not a paired-device Ollama URL: ${url}`)
  const api = platformApi()
  if (!api?.pairedOllamaRequest) throw new Error('This device cannot reach a paired Mac\'s Ollama (LAN sync is not available).')
  const signal = init.signal ?? undefined
  signal?.throwIfAborted()
  const body = typeof init.body === 'string' ? init.body : ''
  const requestId = crypto.randomUUID()
  const reply = new RelayedReply(() => void api.cancelPairedOllamaRequest?.(requestId))
  const onAbort = () => reply.abort(abortReason(signal))
  signal?.addEventListener('abort', onAbort, { once: true })
  const relayed = api.pairedOllamaRequest(
    { requestId, deviceId: target.deviceId, method: (init.method ?? 'GET').toUpperCase(), path: target.path, ...(body ? { body } : {}) },
    (event) => reply.receive(event),
  )
  void (async () => {
    try {
      let answer: Awaited<typeof relayed>
      try {
        answer = await relayed
      } catch (error) {
        reply.fail(signal?.aborted ? abortReason(signal) : error)
        return
      }
      reply.end(answer.status, answer.pieces)
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  })()
  return reply.response
}

/** One relayed reply: a Response once the status arrives, whose body the pieces feed in order. */
class RelayedReply {
  readonly response: Promise<Response>
  private resolve!: (response: Response) => void
  private reject!: (error: unknown) => void
  private controller!: ReadableStreamDefaultController<Uint8Array>
  private readonly body: ReadableStream<Uint8Array>
  private opened = false
  private finished = false
  private received = 0

  private readonly cancelNative: () => void

  constructor(cancelNative: () => void) {
    this.cancelNative = cancelNative
    this.response = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject })
    this.body = new ReadableStream<Uint8Array>({
      start: (controller) => { this.controller = controller },
      cancel: () => this.stop(),
    })
  }

  receive(event: PairedOllamaReplyEvent) {
    if (this.finished) return
    if (event.status !== undefined) this.open(event.status)
    if (event.data === undefined) return
    if (!this.opened || event.index !== this.received) return this.fail(new Error('The paired Mac\'s Ollama reply arrived out of order.'))
    this.received += 1
    this.controller.enqueue(base64ToBytes(event.data))
  }

  end(status: number, pieces: number) {
    if (this.finished) return
    this.open(status)
    if (this.received !== pieces) return this.fail(new Error('The paired Mac\'s Ollama reply arrived incomplete.'))
    this.finished = true
    this.controller.close()
  }

  fail(error: unknown) {
    if (this.finished) return
    this.finished = true
    if (this.opened) this.controller.error(error)
    else this.reject(error)
  }

  /** The caller aborted: fail what it waits on and stop the native call. */
  abort(reason: unknown) {
    if (this.finished) return
    this.fail(reason)
    this.cancelNative()
  }

  /** The reader cancelled the body: nothing reads the rest, so stop the native call. */
  private stop() {
    if (this.finished) return
    this.finished = true
    this.cancelNative()
  }

  private open(status: number) {
    if (this.opened) return
    this.opened = true
    this.resolve(new Response(this.body, { status, headers: { 'content-type': 'application/json' } }))
  }
}

function abortReason(signal: AbortSignal | undefined): unknown {
  return signal?.reason instanceof Error ? signal.reason : abortError()
}
