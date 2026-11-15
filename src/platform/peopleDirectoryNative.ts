// iOS transport for People directory lookups (PHASES-1-9-PLAN.md H2): maps the
// shared lookup request to the PoutinePeopleDirectory plugin (the Keychain
// token never enters the web view) and the plugin's answer text back to the
// shared response, parsing JSON here exactly like Electron main does.
import type { PeopleDirectoryLookupRequest, PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'
import type { PoutinePeopleDirectoryLookupRequest, PoutinePeopleDirectoryLookupResponse } from './nativeContracts.generated'

export function nativePeopleDirectoryLookupRequest(request: PeopleDirectoryLookupRequest): PoutinePeopleDirectoryLookupRequest {
  const { config } = request
  return {
    vaultKey: request.vaultKey,
    urlTemplate: config.urlTemplate,
    email: request.email,
    headers: { ...config.headers },
    authHeader: config.auth.header,
    authScheme: config.auth.scheme,
    timeoutMs: config.timeoutMs,
  }
}

export function peopleDirectoryResponseFromNative(result: PoutinePeopleDirectoryLookupResponse): PeopleDirectoryLookupResponse {
  const where = {
    ...(result.status ? { status: result.status } : {}),
    ...(result.origin ? { origin: result.origin } : {}),
  }
  if (!result.ok) return { ok: false, reason: result.reason ?? 'network', ...where }
  const text = result.bodyText ?? ''
  try {
    return { ok: true, status: result.status ?? 200, origin: result.origin ?? '', body: text.trim() ? JSON.parse(text) as unknown : null }
  } catch {
    return { ok: false, reason: 'malformed-json', ...where }
  }
}
