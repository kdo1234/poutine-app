/**
 * The in-flight table and the response pump the two main-process HTTP relays share (providerRelay.ts for keyed
 * providers, localModelRelay.ts for Ollama and MLX): one request id per sender, its abort controller, and the
 * response body sent back as numbered `chunk` events ended by one `end` or `error`.
 */
import type { ProviderRelayEvent } from '../src/platform/agentPlatformTypes'
import { errorMessage } from '../src/domain/errors'
import { readBodyChunks } from '../src/domain/streamReaders'

export type RelayTarget = { senderId: number; send: (event: ProviderRelayEvent) => void }

export function createRelayStreams() {
  const inFlight = new Map<string, { senderId: number; controller: AbortController }>()
  const keyFor = (senderId: number, requestId: string) => `${senderId}:${requestId}`

  return {
    /** Starts tracking `requestId`; a request already running under that id is aborted. */
    begin(senderId: number, requestId: string): AbortController {
      const controller = new AbortController()
      const mapKey = keyFor(senderId, requestId)
      inFlight.get(mapKey)?.controller.abort()
      inFlight.set(mapKey, { senderId, controller })
      return controller
    },
    /** The request ended before its body was pumped. */
    drop(senderId: number, requestId: string): void {
      inFlight.delete(keyFor(senderId, requestId))
    },
    async pump(target: RelayTarget, requestId: string, response: Response, controller: AbortController): Promise<void> {
      try {
        if (response.body) {
          for await (const value of readBodyChunks(response, controller.signal)) {
            if (controller.signal.aborted) break
            target.send({ requestId, type: 'chunk', chunk: value })
          }
        }
        if (controller.signal.aborted) target.send({ requestId, type: 'error', error: 'The request was aborted.', aborted: true })
        else target.send({ requestId, type: 'end' })
      } catch (error) {
        target.send({ requestId, type: 'error', error: errorMessage(error), aborted: controller.signal.aborted })
      } finally {
        inFlight.delete(keyFor(target.senderId, requestId))
      }
    },
    abort(senderId: number, requestId: string): boolean {
      const entry = inFlight.get(keyFor(senderId, requestId))
      if (!entry) return false
      entry.controller.abort()
      return true
    },
  }
}
