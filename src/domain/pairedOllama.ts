/**
 * Secured LAN Ollama (decision 8): how an iPhone/iPad names a PAIRED Mac's Ollama.
 *
 * A model the paired Mac shares has the base URL `poutine-paired-ollama://<deviceId>`. It
 * is not a network address: every request to it goes through the native LAN sync link
 * (src/services/pairedOllamaRelay.ts → PoutineLanSync.ollamaRequest), sealed under the
 * pairing keys and signed, to the Mac's Ollama on 127.0.0.1. No plain-HTTP Ollama port is
 * ever dialed or exposed.
 */
const pairedOllamaScheme = 'poutine-paired-ollama:'

export function pairedOllamaBaseUrl(deviceId: string): string {
  return `${pairedOllamaScheme}//${encodeURIComponent(deviceId)}`
}

/** The paired device a base URL (or a request URL under it) names, or null. */
export function pairedOllamaDeviceId(url: string | undefined): string | null {
  const parsed = parsePairedOllamaUrl(url)
  return parsed ? parsed.deviceId : null
}

/** Split `poutine-paired-ollama://<deviceId>/api/...` into the device and the API path. */
export function parsePairedOllamaUrl(url: string | undefined): { deviceId: string; path: string } | null {
  const prefix = `${pairedOllamaScheme}//`
  if (!url?.startsWith(prefix)) return null
  const rest = url.slice(prefix.length)
  const slash = rest.indexOf('/')
  const encodedId = slash === -1 ? rest : rest.slice(0, slash)
  if (!encodedId) return null
  try {
    return { deviceId: decodeURIComponent(encodedId), path: slash === -1 ? '' : rest.slice(slash) }
  } catch {
    // best-effort: a route that does not decode is not a paired path
    return null
  }
}
