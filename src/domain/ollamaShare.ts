import { isStrictLoopbackUrl } from './loopbackUrl'
import { readSetting } from './settings/readSetting'

/** What the Ollama share does now (F13, L318): off, sharing this Mac's Ollama on a port, or refused with a reason the owner reads. */
export type OllamaShareState = { kind: 'off' } | { kind: 'on'; port: number } | { kind: 'refused'; reason: string }

export const ollamaShareNonLoopbackReason = 'Unable to share: the Ollama address is not on this Mac. Use a localhost address in Models.'

/** The port of an Ollama base URL (`http://localhost:11434` -> 11434; no port -> the scheme's default). */
export function ollamaPortOfBaseUrl(baseUrl: string): number | null {
  try {
    const url = new URL(baseUrl)
    return Number(url.port) || (url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : null)
  } catch {
    // best-effort: text that is not a URL has no port
    return null
  }
}

/** The one rule: only a loopback base URL is shared, since the relay forwards this Mac's own Ollama. */
export function ollamaShareState(settings: Record<string, unknown>): OllamaShareState {
  if (!readSetting(settings, 'ollamaShareEnabled')) return { kind: 'off' }
  const baseUrl = readSetting(settings, 'ollamaBaseUrl')
  const port = ollamaPortOfBaseUrl(baseUrl)
  if (!isStrictLoopbackUrl(baseUrl) || port === null) return { kind: 'refused', reason: ollamaShareNonLoopbackReason }
  return { kind: 'on', port }
}

/** The line Settings shows under the switch: what is shared, or why it is not. Off needs no line. */
export function ollamaShareSettingsLine(state: OllamaShareState): { text: string; error: boolean } | null {
  if (state.kind === 'on') return { text: `Sharing the Ollama on port ${state.port} with paired devices.`, error: false }
  if (state.kind === 'refused') return { text: state.reason, error: true }
  return null
}
