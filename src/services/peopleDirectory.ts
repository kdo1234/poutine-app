/**
 * People directory (generic REST lookup) — renderer owner (PHASES-1-9-PLAN.md
 * H2; docs/ui-component-strategy.md "People Directory Lookup").
 *
 * - Config: `settings/people-directory.yaml` in the vault (synced), read and
 *   written here (domain rules in src/domain/peopleDirectoryConfig.ts).
 * - Consent: the consent owner (src/services/consentStore.ts, kind
 *   people-directory) — no email leaves this device for an origin the user has
 *   not agreed to.
 * - Token: per device through the platform (Electron main secret store /
 *   iOS Keychain), bound to the configured origin, never read back.
 * - Lookups: `createPeopleDirectoryClient` — one request in flight per email,
 *   answers (found / no match) cached per email for the configured lifetime,
 *   failures never cached. The HTTP runs in the platform transport.
 *
 * Lazy: imported on first use (Settings section, email entry), never at startup.
 */
import { peopleDirectoryConsented } from './consentStore'
import { waitUntilOnline } from '../domain/networkReachability'
import { platformApi, platformCapability } from '../platform/platformApi'
import { readVaultFile } from './vaultFileRead'
import { updateVaultTextFile } from './vaultTextFileWrite'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import {
  buildPeopleDirectoryUrl,
  parsePeopleDirectoryConfigYaml,
  peopleDirectoryConfigDocument,
  peopleDirectoryConfigRelativePath,
  peopleDirectoryOrigin,
  serializePeopleDirectoryConfig,
  type PeopleDirectoryConfig,
} from '../domain/peopleDirectoryConfig'
import { mapPeopleDirectoryResponse, type PeopleDirectoryFields } from '../domain/peopleDirectoryMapping'
import { normalizeEmail } from '../domain/personEmail'
import {
  peopleDirectoryFailureMessage,
  type PeopleDirectoryLookupFailure,
  type PeopleDirectoryLookupRequest,
  type PeopleDirectoryLookupResponse,
  type PeopleDirectoryTokenStatus,
} from '../domain/peopleDirectoryWire'
import type { PeopleDirectoryTokenRequest } from '../platform/vaultPlatformTypes'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { nowMs } from '../domain/dateKeys'

export type PeopleDirectoryOutcome =
  | { kind: 'found'; origin: string; fields: PeopleDirectoryFields; mappingErrors: string[] }
  | { kind: 'not-found'; origin?: string }
  | { kind: 'failed'; reason: PeopleDirectoryLookupFailure; origin?: string; status?: number; message: string }

export type PeopleDirectoryTransport = (request: PeopleDirectoryLookupRequest) => Promise<PeopleDirectoryLookupResponse>

function configPath(vaultRoot: string) {
  return joinVaultPath(vaultRoot, peopleDirectoryConfigRelativePath)
}

/** True when this platform can run lookups (Electron main or the iOS plugin). */
export function peopleDirectoryAvailable(): boolean {
  return Boolean(platformCapability('secureKeyStorage')?.peopleDirectoryLookup)
}

/**
 * `blocked`: the file exists but can't be read, isn't valid YAML or is in another
 * format — the settings must not be saved over it (READ-2, STORE-4).
 */
export async function loadPeopleDirectoryConfig(vaultRoot: string): Promise<{ config: PeopleDirectoryConfig; errors: string[]; blocked?: boolean }> {
  const api = platformApi()
  if (!api?.readFile || !vaultRoot || vaultRoot === noVaultSelectedLabel) return parsePeopleDirectoryConfigYaml('')
  const read = await readVaultFile(configPath(vaultRoot))
  if (read.status === 'absent') return parsePeopleDirectoryConfigYaml('')
  if (read.status === 'unreadable') {
    return { ...parsePeopleDirectoryConfigYaml(''), errors: [`The people directory settings file could not be read (${read.message}); it is left unchanged.`], blocked: true }
  }
  const parsed = parsePeopleDirectoryConfigYaml(read.text)
  return 'error' in peopleDirectoryConfigDocument(read.text) ? { ...parsed, blocked: true } : parsed
}

/** Compare-before-write; keeps unknown keys; never replaces a file it can't read or parse. */
export async function savePeopleDirectoryConfig(vaultRoot: string, config: PeopleDirectoryConfig): Promise<void> {
  const api = platformApi()
  if (!api?.writeFile && !api?.writeFileIfUnchanged) throw new Error('Vault API is unavailable.')
  await updateVaultTextFile(configPath(vaultRoot), {
    next: (current) => {
      if (current === null) return serializePeopleDirectoryConfig(config)
      const parsed = peopleDirectoryConfigDocument(current)
      if ('error' in parsed) throw new Error(`${parsed.error} It was not overwritten.`)
      return serializePeopleDirectoryConfig(config, parsed.document)
    },
  })
}

export async function getPeopleDirectoryTokenStatus(vaultKey: string): Promise<PeopleDirectoryTokenStatus> {
  const api = platformApi()
  if (!api?.peopleDirectoryTokenStatus) return { saved: false }
  try {
    return await api.peopleDirectoryTokenStatus(vaultKey)
  } catch {
    return { saved: false }
  }
}

export async function savePeopleDirectoryToken(request: PeopleDirectoryTokenRequest): Promise<{ origin: string }> {
  const api = platformApi()
  if (!api?.setPeopleDirectoryToken) throw new Error('Secure token storage is not available on this device.')
  const { origin } = await api.setPeopleDirectoryToken(request)
  return { origin }
}

export async function removePeopleDirectoryToken(vaultKey: string): Promise<void> {
  await platformCapability('secureKeyStorage')?.deletePeopleDirectoryToken(vaultKey)
}

function failed(response: Extract<PeopleDirectoryLookupResponse, { ok: false }>, config: PeopleDirectoryConfig): PeopleDirectoryOutcome {
  return {
    kind: 'failed',
    reason: response.reason,
    ...(response.origin ? { origin: response.origin } : {}),
    ...(response.status ? { status: response.status } : {}),
    message: peopleDirectoryFailureMessage(response, config.timeoutMs),
  }
}

export type PeopleDirectoryLookupInput = { vaultKey: string; vaultRoot: string; email: string; config: PeopleDirectoryConfig }

export function createPeopleDirectoryClient(deps: {
  /** null → lookups are unavailable on this platform. */
  transport: PeopleDirectoryTransport | null
  consented: (vaultKey: string, origin: string) => Promise<boolean>
  now?: () => number
}) {
  const now = deps.now ?? (() => nowMs())
  const cache = new Map<string, { at: number; outcome: PeopleDirectoryOutcome }>()
  const inFlight = new Map<string, Promise<PeopleDirectoryOutcome>>()

  async function run(input: PeopleDirectoryLookupInput, email: string, origin: string, key: string, ttlMs: number): Promise<PeopleDirectoryOutcome> {
    const { config } = input
    if (!deps.transport) return failed({ ok: false, reason: 'unavailable' }, config)
    let response: PeopleDirectoryLookupResponse
    try {
      // Offline: the lookup waits (same key, so one request) and runs when the connection is back.
      await waitUntilOnline({ url: origin })
      response = await deps.transport({ vaultKey: input.vaultKey, vaultRoot: input.vaultRoot, email, config })
    } catch {
      return failed({ ok: false, reason: 'network', origin }, config)
    }
    let outcome: PeopleDirectoryOutcome
    if (response.ok) {
      const mapped = mapPeopleDirectoryResponse(response.body, config.mapping)
      outcome = mapped.found
        ? { kind: 'found', origin: response.origin, fields: mapped.fields, mappingErrors: mapped.errors }
        : { kind: 'not-found', origin: response.origin }
    } else if (response.reason === 'not-found') {
      outcome = { kind: 'not-found', ...(response.origin ? { origin: response.origin } : {}) }
    } else {
      return failed(response, config)
    }
    if (ttlMs > 0) cache.set(key, { at: now(), outcome })
    return outcome
  }

  return {
    async lookup(input: PeopleDirectoryLookupInput): Promise<PeopleDirectoryOutcome> {
      const { config } = input
      if (!config.urlTemplate) return failed({ ok: false, reason: 'not-configured' }, config)
      if (!config.enabled) return failed({ ok: false, reason: 'disabled' }, config)
      const built = buildPeopleDirectoryUrl(config.urlTemplate, input.email)
      if (!built.ok) return failed({ ok: false, reason: built.reason === 'invalid-email' ? 'invalid-email' : 'invalid-config' }, config)
      const email = normalizeEmail(input.email)
      const origin = peopleDirectoryOrigin(config.urlTemplate)
      if (!(await deps.consented(input.vaultKey, origin))) return failed({ ok: false, reason: 'consent-required', origin }, config)
      const key = [input.vaultKey, config.urlTemplate, JSON.stringify(config.mapping), email].join('\n')
      const ttlMs = config.cacheMinutes * 60_000
      const cached = cache.get(key)
      if (cached && now() - cached.at < ttlMs) return cached.outcome
      const pending = inFlight.get(key)
      if (pending) return pending
      const request = run(input, email, origin, key, ttlMs).finally(() => inFlight.delete(key))
      inFlight.set(key, request)
      return request
    },
    clear() {
      cache.clear()
    },
  }
}

/** The app's client: the platform transport + device-local consent. */
export function platformPeopleDirectoryClient() {
  const api = platformApi()
  const transport = api?.peopleDirectoryLookup ? (request: PeopleDirectoryLookupRequest) => api.peopleDirectoryLookup!(request) : null
  return createPeopleDirectoryClient({ transport, consented: peopleDirectoryConsented })
}
