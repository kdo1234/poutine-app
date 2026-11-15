// People directory (generic REST lookup) configuration — PHASES-1-9-PLAN.md
// H2, rule: people are keyed by email and their details come from a
// user-configured REST API, called ONLY when an email is entered.
//
// The configuration is vault settings (it syncs): `settings/people-directory.yaml`,
// a file of its own so builds that predate it (and rewrite settings.yaml to
// the keys they know) never strip it. The token is NOT here — it is stored per
// device (Mac: main-process secret store; iOS: Keychain) and bound to the
// origin it was saved for, so a synced change of the URL can never send the
// token to another host.
//
// Pure and shared by the renderer and Electron main (which reads this file
// itself to decide which origin a lookup may reach). Swift mirrors the URL
// policy (PoutineSyncCore PeopleDirectoryLookup.swift) through
// the shared directory-url-policy.json contract (beside the other person contracts).
import { dump, load } from 'js-yaml'
import { isPrivateNetworkHostname, isStrictLoopbackHostname } from './loopbackUrl'
import { normalizeEmail } from './personEmail'
import { isRecord } from './unknownText'
import { iosPlainHttpProblem } from './baseUrl'
import { scalarText } from './scalarText'

const peopleDirectoryConfigFormat = 'poutine.people-directory.v1'
export const peopleDirectoryConfigRelativePath = 'settings/people-directory.yaml'
const peopleDirectoryEmailPlaceholder = '{email}'

const peopleDirectoryMappingKeys = ['root', 'name', 'firstName', 'lastName', 'jobTitle', 'organization', 'phone', 'photoUrl', 'externalId'] as const
export type PeopleDirectoryMappingKey = (typeof peopleDirectoryMappingKeys)[number]
export type PeopleDirectoryMapping = Partial<Record<PeopleDirectoryMappingKey, string>>

export type PeopleDirectoryConfig = {
  enabled: boolean
  /** `https://host/people?email={email}`; {email} is replaced by the
   *  normalized, percent-encoded address. */
  urlTemplate: string
  method: 'GET'
  /** Non-secret request headers (synced). Auth headers are refused here. */
  headers: Record<string, string>
  /** How the device token is sent: `<header>: <scheme> <token>` (no scheme → the bare token). */
  auth: { header: string; scheme: string }
  timeoutMs: number
  /** How long a lookup answer is reused for the same email on this device. */
  cacheMinutes: number
  mapping: PeopleDirectoryMapping
}

const peopleDirectoryTimeoutBounds = { min: 1_000, max: 30_000, default: 8_000 } as const
const peopleDirectoryCacheBounds = { min: 0, max: 7 * 24 * 60, default: 60 } as const

export const defaultPeopleDirectoryConfig: PeopleDirectoryConfig = {
  enabled: false,
  urlTemplate: '',
  method: 'GET',
  headers: {},
  auth: { header: 'Authorization', scheme: 'Bearer' },
  timeoutMs: peopleDirectoryTimeoutBounds.default,
  cacheMinutes: peopleDirectoryCacheBounds.default,
  mapping: {},
}

type PeopleDirectoryUrlRejection =
  | 'missing-placeholder'
  | 'email-in-origin'
  | 'invalid-url'
  | 'unsupported-scheme'
  | 'credentials-in-url'
  | 'insecure-http'
  | 'invalid-email'

export type PeopleDirectoryUrlResult =
  | { ok: true; url: string; origin: string }
  | { ok: false; reason: PeopleDirectoryUrlRejection }

const peopleDirectoryUrlRejectionMessages: Record<PeopleDirectoryUrlRejection, string> = {
  'missing-placeholder': 'The URL must contain {email} where the address goes.',
  'email-in-origin': '{email} must be in the path or query of the URL, not in the host.',
  'invalid-url': 'The URL is not valid.',
  'unsupported-scheme': 'The URL must start with https://.',
  'credentials-in-url': 'Remove the user name and password from the URL — save a token on this device instead.',
  'insecure-http': 'The URL must use https unless it points at this device or your local network.',
  'invalid-email': 'Enter a valid email address.',
}

/** Header names that carry credentials: never stored in (synced) vault settings. */
const credentialHeaderNames = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key'])
const headerNamePattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
const schemeAuthorityOnly = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*$/iu

function templateRejection(template: string): PeopleDirectoryUrlRejection | null {
  const at = template.indexOf(peopleDirectoryEmailPlaceholder)
  if (at < 0) return 'missing-placeholder'
  if (schemeAuthorityOnly.test(template.slice(0, at))) return 'email-in-origin'
  let parsed: URL
  try {
    parsed = new URL(template.replaceAll(peopleDirectoryEmailPlaceholder, 'x'))
  } catch {
    // best-effort: a template that is not a URL is the validation answer
    return 'invalid-url'
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'unsupported-scheme'
  if (parsed.username || parsed.password) return 'credentials-in-url'
  if (iosPlainHttpProblem(parsed)) return 'insecure-http'
  if (parsed.protocol === 'http:' && !isStrictLoopbackHostname(parsed.hostname) && !isPrivateNetworkHostname(parsed.hostname)) return 'insecure-http'
  return null
}

/** The origin a template's requests go to (and a saved token is bound to);
 *  '' when the template is not acceptable. */
export function peopleDirectoryOrigin(template: string): string {
  const trimmed = template.trim()
  if (!trimmed || templateRejection(trimmed)) return ''
  return new URL(trimmed.replaceAll(peopleDirectoryEmailPlaceholder, 'x')).origin
}

/** Builds the lookup URL for one address, enforcing the URL policy. */
export function buildPeopleDirectoryUrl(template: string, rawEmail: string): PeopleDirectoryUrlResult {
  const trimmed = template.trim()
  const rejection = templateRejection(trimmed)
  if (rejection) return { ok: false, reason: rejection }
  const email = normalizeEmail(rawEmail)
  if (!email) return { ok: false, reason: 'invalid-email' }
  const url = trimmed.replaceAll(peopleDirectoryEmailPlaceholder, encodeURIComponent(email))
  let origin: string
  try {
    origin = new URL(url).origin
  } catch {
    return { ok: false, reason: 'invalid-url' }
  }
  // The email must never move the request to another origin.
  if (origin !== peopleDirectoryOrigin(trimmed)) return { ok: false, reason: 'email-in-origin' }
  return { ok: true, url, origin }
}

function clampInteger(value: unknown, bounds: { min: number; max: number; default: number }) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : bounds.default
  return Math.min(bounds.max, Math.max(bounds.min, number))
}

/** Parses the (already YAML-decoded) config; unusable parts fall back to
 *  defaults and are reported in `errors` (shown in Settings). */
export function parsePeopleDirectoryConfig(raw: unknown): { config: PeopleDirectoryConfig; errors: string[] } {
  const data = isRecord(raw) ? raw : {}
  const errors: string[] = []
  const urlTemplate = typeof data.urlTemplate === 'string' ? data.urlTemplate.trim() : ''
  if (data.method !== undefined && scalarText(data.method).toUpperCase() !== 'GET') errors.push('Only GET lookups are supported.')
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(isRecord(data.headers) ? data.headers : {})) {
    if (credentialHeaderNames.has(name.toLowerCase())) {
      errors.push(`The ${name} header is not stored in vault settings — save the token on this device instead.`)
    } else if (!headerNamePattern.test(name)) {
      errors.push(`Header name "${name}" is not valid.`)
    } else if (typeof value === 'string' || typeof value === 'number') {
      headers[name] = String(value).replace(/[\r\n]/gu, ' ').trim()
    }
  }
  const rawAuth = isRecord(data.auth) ? data.auth : {}
  let authHeader = typeof rawAuth.header === 'string' && rawAuth.header.trim() ? rawAuth.header.trim() : defaultPeopleDirectoryConfig.auth.header
  if (!headerNamePattern.test(authHeader)) {
    errors.push(`Token header name "${authHeader}" is not valid.`)
    authHeader = defaultPeopleDirectoryConfig.auth.header
  }
  const authScheme = typeof rawAuth.scheme === 'string' ? rawAuth.scheme.trim() : defaultPeopleDirectoryConfig.auth.scheme
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === authHeader.toLowerCase()) {
      delete headers[name]
      errors.push(`The ${name} header carries the token — save the token on this device instead.`)
    }
  }
  const mapping: PeopleDirectoryMapping = {}
  const rawMapping = isRecord(data.mapping) ? data.mapping : {}
  for (const key of peopleDirectoryMappingKeys) {
    const value = rawMapping[key]
    if (typeof value === 'string' && value.trim()) mapping[key] = value.trim()
  }
  if (urlTemplate) {
    const rejection = templateRejection(urlTemplate)
    if (rejection) errors.push((rejection === 'insecure-http' ? iosPlainHttpProblem(urlTemplate.replaceAll(peopleDirectoryEmailPlaceholder, 'x')) : null) ?? peopleDirectoryUrlRejectionMessages[rejection])
  }
  return {
    config: {
      enabled: data.enabled === true,
      urlTemplate,
      method: 'GET',
      headers,
      auth: { header: authHeader, scheme: authScheme },
      timeoutMs: clampInteger(data.timeoutMs, peopleDirectoryTimeoutBounds),
      cacheMinutes: clampInteger(data.cacheMinutes, peopleDirectoryCacheBounds),
      mapping,
    },
    errors,
  }
}

export function parsePeopleDirectoryConfigYaml(raw: string): { config: PeopleDirectoryConfig; errors: string[] } {
  let data: unknown
  try {
    data = raw.trim() ? load(raw) : {}
  } catch {
    return { config: defaultPeopleDirectoryConfig, errors: ['The people directory settings file is not valid YAML.'] }
  }
  if (isRecord(data) && typeof data.format === 'string' && data.format !== peopleDirectoryConfigFormat) {
    return { config: defaultPeopleDirectoryConfig, errors: ['Unsupported people directory settings format.'] }
  }
  return parsePeopleDirectoryConfig(data)
}

const knownConfigKeys = new Set(['format', 'enabled', 'urlTemplate', 'method', 'headers', 'auth', 'timeoutMs', 'cacheMinutes', 'mapping'])
const knownAuthKeys = new Set(['header', 'scheme'])

function unknownEntries(data: unknown, known: ReadonlySet<string> | readonly string[]): Record<string, unknown> {
  if (!isRecord(data)) return {}
  const has = (key: string) => (Array.isArray(known) ? known.includes(key) : (known as ReadonlySet<string>).has(key))
  return Object.fromEntries(Object.entries(data).filter(([key]) => !has(key)))
}

/**
 * The settings file as a YAML mapping a save may write over, or why not: a file
 * that is not valid YAML, not a mapping, or in another format is never replaced
 * (STORE-4).
 */
export function peopleDirectoryConfigDocument(raw: string): { document: Record<string, unknown> } | { error: string } {
  let data: unknown
  try {
    data = raw.trim() ? load(raw) : {}
  } catch {
    return { error: 'The people directory settings file is not valid YAML.' }
  }
  if (data === null || data === undefined) return { document: {} }
  if (!isRecord(data)) return { error: 'The people directory settings file is not a YAML mapping.' }
  if (typeof data.format === 'string' && data.format !== peopleDirectoryConfigFormat) return { error: 'Unsupported people directory settings format.' }
  return { document: data }
}

/** `unknownFrom`: the file's document; keys this build does not know (top level,
 *  `auth`, `mapping`) are written back unchanged. */
export function serializePeopleDirectoryConfig(config: PeopleDirectoryConfig, unknownFrom: Record<string, unknown> = {}): string {
  return dump({
    format: peopleDirectoryConfigFormat,
    enabled: config.enabled,
    urlTemplate: config.urlTemplate,
    method: config.method,
    headers: config.headers,
    auth: { ...unknownEntries(unknownFrom.auth, knownAuthKeys), ...config.auth },
    timeoutMs: config.timeoutMs,
    cacheMinutes: config.cacheMinutes,
    mapping: { ...unknownEntries(unknownFrom.mapping, peopleDirectoryMappingKeys), ...config.mapping },
    ...unknownEntries(unknownFrom, knownConfigKeys),
  }, { lineWidth: -1, noRefs: true, quotingType: '"', sortKeys: false })
}

/** True when lookups can run: enabled and a usable URL template. */
export function peopleDirectoryReady(config: PeopleDirectoryConfig): boolean {
  return config.enabled && peopleDirectoryOrigin(config.urlTemplate) !== ''
}

/** The Authorization-style header line for a token, per the config. */
export function peopleDirectoryAuthHeader(config: Pick<PeopleDirectoryConfig, 'auth'>, token: string): [string, string] {
  const scheme = config.auth.scheme.trim()
  return [config.auth.header, scheme ? `${scheme} ${token}` : token]
}
