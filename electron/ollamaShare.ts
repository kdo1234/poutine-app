import { randomUUID } from 'node:crypto'
import { ollamaShareState } from '../src/domain/ollamaShare'

const ollamaShareKey = 'ollamaShareEnabled'

export type OllamaShareCommand = { id: string; command: 'set_ollama_share'; ollamaPort?: number }

/** Sharing sends the port of the configured Ollama; off, or a refused (non-loopback) address, sends no port. */
function command(settings: Record<string, unknown>): OllamaShareCommand {
  const state = ollamaShareState(settings)
  return state.kind === 'on' ? { id: randomUUID(), command: 'set_ollama_share', ollamaPort: state.port } : { id: randomUUID(), command: 'set_ollama_share' }
}

/** The settings keys whose change re-sends the share: the switch and the address it shares. */
const ollamaShareKeys: readonly string[] = [ollamaShareKey, 'ollamaBaseUrl']

/** Tells a running helper about a changed switch or address; no helper (`write` null) needs nothing, its spawn replays (F13, L318). */
export function sendOllamaShareChange(keys: readonly string[], settings: Record<string, unknown>, write: ((command: OllamaShareCommand) => void) | null): void {
  if (!write || !keys.some((key) => ollamaShareKeys.includes(key))) return
  write(command(settings))
}

/** Replays the switch into a fresh helper: it starts with sharing off, so only a shared address is sent. */
export function replayOllamaShare(settings: Record<string, unknown>, write: (command: OllamaShareCommand) => void): void {
  if (ollamaShareState(settings).kind === 'on') write(command(settings))
}
