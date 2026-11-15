/**
 * Destination binding for secrets main sends on the renderer's behalf
 * (provider API keys, per-vault remote sync tokens).
 * Same idea as the tracker relay, which fixes a credential's site when it is
 * saved (electron/trackerRelay.ts).
 *
 * The destinations themselves (provider base URLs, the
 * remote URL) are renderer-editable settings, so they never decide alone
 * where a stored secret goes. A secret may be sent to a destination only when:
 *   - the destination was bound when the secret was saved — safe, because the
 *     caller had to supply the secret itself, so it can only bind a secret it
 *     already knows; or
 *   - it is a known local service on this device at its default port, for
 *     the secret that belongs to it (`localServiceDefaultPorts`: the
 *     OpenAI-compatible endpoint key on port 4000 or Ollama's 11434). Any other loopback port is a prompt like a
 *     remote host (SEC-4): any local process can listen on loopback; or
 *   - the user approves it in a main-process confirmation naming the host
 *     (a legacy secret saved before binding, or a destination changed in
 *     Settings afterwards). Approval binds it; a refusal is remembered for the
 *     session so a renderer cannot prompt-bomb.
 * Bindings live in the secret store (main-only) and are cleared with the secret.
 */
import { urlOriginAndPath } from '../src/domain/baseUrl'
import type { SecretStore } from './secretStore'
import { assertSafeSecretKey } from './security'
import { isStrictLoopbackUrl } from '../src/domain/loopbackUrl'

export type DestinationConfirmRequest = { purpose: string; destination: string; host: string }
export type DestinationConfirm = (request: DestinationConfirmRequest) => Promise<boolean>

type Store = Pick<SecretStore, 'get' | 'set' | 'delete'>

/**
 * The loopback ports a secret may go to without asking: the default port of the
 * local service it belongs to (an OpenAI-compatible endpoint on 4000, Ollama's OpenAI-compatible API
 * 11434).
 */
const localServiceDefaultPorts: Readonly<Record<string, readonly number[]>> = {
  apiKey_openaiCompatible: [4000, 11434],
}

/** True when `destination` is this device's default port for the service `secretName` belongs to. */
export function isKnownLocalServiceDestination(secretName: string, destination: string): boolean {
  if (!isStrictLoopbackUrl(destination)) return false
  const url = new URL(destination)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  return (localServiceDefaultPorts[secretName] ?? []).includes(port)
}

/** `origin + path` of an http(s) URL without query, hash, credentials or trailing slash; '' when not one. */
export function normalizedSecretDestination(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    // best-effort: a destination that does not parse has no host
    return ''
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return ''
  return urlOriginAndPath(url)
}

function secretDestinationsKey(secretName: string): string {
  return assertSafeSecretKey(`dest_${secretName}`)
}

function parseDestinations(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
  } catch {
    // best-effort: malformed destination text lists no destinations
    return []
  }
}

export function createSecretDestinations(deps: { store: Store; confirm: DestinationConfirm }) {
  const refused = new Set<string>()
  const pending = new Map<string, Promise<boolean>>()

  async function bound(secretName: string): Promise<string[]> {
    return parseDestinations(await deps.store.get(secretDestinationsKey(secretName)))
  }

  async function add(secretName: string, destination: string) {
    const current = await bound(secretName)
    if (current.includes(destination)) return
    await deps.store.set(secretDestinationsKey(secretName), JSON.stringify([...current, destination].slice(-16)))
  }

  return {
    bound,

    /** Bind exactly this destination when the secret is (re)saved; '' clears the bindings. */
    async bindOnSave(secretName: string, destination: string) {
      const key = secretDestinationsKey(secretName)
      if (destination) await deps.store.set(key, JSON.stringify([destination]))
      else await deps.store.delete(key)
      for (const entry of [...refused]) if (entry.startsWith(`${secretName}\n`)) refused.delete(entry)
    },

    async clear(secretName: string) {
      await deps.store.delete(secretDestinationsKey(secretName))
    },

    /** May `secretName` go to `destination` (normalized)? May ask the user once. */
    async approve(secretName: string, destination: string, purpose: string): Promise<boolean> {
      if (!destination) return false
      if ((await bound(secretName)).includes(destination)) return true
      if (isKnownLocalServiceDestination(secretName, destination)) {
        await add(secretName, destination)
        return true
      }
      const memo = `${secretName}\n${destination}`
      if (refused.has(memo)) return false
      const inFlight = pending.get(memo)
      if (inFlight) return inFlight
      const decision = (async () => {
        // best-effort: a destination confirmation that fails is not approval
        const approved = await deps.confirm({ purpose, destination, host: new URL(destination).host }).catch(() => false)
        if (approved) await add(secretName, destination)
        else refused.add(memo)
        return approved
      })().finally(() => pending.delete(memo))
      pending.set(memo, decision)
      return decision
    },
  }
}

export type SecretDestinations = ReturnType<typeof createSecretDestinations>
