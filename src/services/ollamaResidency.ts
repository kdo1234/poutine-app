/**
 * Memory guardrails for the local Ollama (reports/tech-stt-local-models.md
 * §5.5):
 * - shorter keep-alive unless AC is confirmed: 30 min after use on AC, 5 min
 *   on battery and when the host power source is unknown;
 * - one chat model loaded at a time: before a request switches to another
 *   model on this device's Ollama, other resident chat models are unloaded
 *   (embedding models are small and shared with background indexing, so they
 *   stay). A paired Mac's Ollama manages its own memory — never evicted from here.
 * The guard is best-effort: a failed check never blocks the request.
 */
import { currentPowerSource, type PowerSource } from '../domain/powerState'
import { urlHost } from '../domain/loopbackUrl'

const ollamaKeepAliveOnAc = '30m'
const ollamaKeepAliveOnBattery = '5m'

/** 30m only when the host reports AC. Unknown is treated as battery. */
export function ollamaKeepAliveFor(powerSource: PowerSource): string {
  return powerSource === 'ac' ? ollamaKeepAliveOnAc : ollamaKeepAliveOnBattery
}

/** keep_alive for the next Ollama request, from the host power source. */
export function currentOllamaKeepAlive(): string {
  return ollamaKeepAliveFor(currentPowerSource())
}

export function isEmbeddingModelName(name: string): boolean {
  return /embed|bge-|e5-|minilm|snowflake-arctic-embed|mxbai/i.test(name)
}

export type OllamaResidencyGuard = {
  /** Call before a chat request to `model` on `baseUrl`. Never throws. */
  beforeRequest(model: string, baseUrl: string): Promise<void>
}

export function createOllamaResidencyGuard(deps: {
  listLoaded: (baseUrl: string) => Promise<string[]>
  unload: (model: string, baseUrl: string) => Promise<void>
}): OllamaResidencyGuard {
  let residentKey = ''
  let pending: Promise<void> = Promise.resolve()
  return {
    beforeRequest(model, baseUrl) {
      if (isEmbeddingModelName(model) || !urlHost(baseUrl).loopback) return Promise.resolve()
      const key = `${baseUrl}\u0000${model}`
      pending = (async () => {
        await pending
        if (residentKey === key) return
        try {
          const loaded = await deps.listLoaded(baseUrl)
          for (const other of loaded) {
            if (other !== model && !isEmbeddingModelName(other)) await deps.unload(other, baseUrl)
          }
          residentKey = key
        } catch {
          // best-effort: Ollama's own eviction still applies
        }
      })()
      return pending
    },
  }
}

let guardEnabled = false

/** Desktop turns the guard on at startup (src/main.tsx); tests and mobile leave it off. */
export function enableOllamaResidencyGuard(enabled = true) {
  guardEnabled = enabled
}

export function ollamaResidencyGuardEnabled(): boolean {
  return guardEnabled
}
