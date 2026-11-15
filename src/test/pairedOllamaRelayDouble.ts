import { vi } from 'vitest'
import type { PairedOllamaRelayRequest, PairedOllamaReplyEvent } from '../platform/platformApiTypes'

/**
 * A native LAN Ollama relay (PlatformApi.pairedOllamaRequest) that answers each call whole:
 * the status, the body as one piece, then the end, as PoutineLanSync streams a reply.
 */
export function wholeReplyRelay(answer: (request: PairedOllamaRelayRequest) => { status: number; body: string }) {
  return vi.fn(async (request: PairedOllamaRelayRequest, onReply: (event: PairedOllamaReplyEvent) => void) => {
    const { status, body } = answer(request)
    onReply({ requestId: request.requestId, status })
    onReply({ requestId: request.requestId, index: 0, data: Buffer.from(body, 'utf8').toString('base64') })
    return { status, pieces: 1 }
  })
}
