// Wire types for a People directory lookup, shared by the renderer service
// and the platform transports (Electron main: electron/peopleDirectoryIpc.ts;
// iOS: the PoutinePeopleDirectory plugin). The HTTP request — with the device
// token — always runs outside the web view; only the JSON answer comes back.
import { consentWords } from './consents'
import type { PeopleDirectoryConfig } from './peopleDirectoryConfig'
import { bodyMaxBytes } from './limits'

export type PeopleDirectoryLookupRequest = {
  /** The vault's durable key (vaultSettingsKeyFor) — tokens and consent are per vault. */
  vaultKey: string
  /** The vault root. Electron main reads settings/people-directory.yaml from
   *  it itself (the only origin a request may reach); the renderer's `config`
   *  is not trusted there. */
  vaultRoot: string
  email: string
  /** The config as the renderer read it (used by the iOS plugin). */
  config: PeopleDirectoryConfig
}

export type PeopleDirectoryLookupFailure =
  | 'not-configured'
  | 'disabled'
  | 'invalid-config'
  | 'invalid-email'
  | 'consent-required'
  | 'token-origin-mismatch'
  | 'not-found'
  | 'unauthorized'
  | 'http-error'
  | 'redirect'
  | 'timeout'
  | 'malformed-json'
  | 'too-large'
  | 'network'
  | 'unavailable'

export type PeopleDirectoryLookupResponse =
  | { ok: true; status: number; origin: string; body: unknown }
  | { ok: false; reason: PeopleDirectoryLookupFailure; origin?: string; status?: number }

export type PeopleDirectoryTokenStatus = { saved: boolean; origin?: string }

/** Largest answer a transport accepts (bytes). */
export const peopleDirectoryMaxResponseBytes = bodyMaxBytes

/** User-facing text for a failed lookup (never blocks saving the person). */
export function peopleDirectoryFailureMessage(response: Extract<PeopleDirectoryLookupResponse, { ok: false }>, timeoutMs?: number): string {
  const host = response.origin ? new URL(response.origin).host : 'the directory'
  switch (response.reason) {
    case 'not-configured': return 'No people directory is set up for this vault (Settings → People directory).'
    case 'disabled': return 'People directory lookups are turned off for this vault.'
    case 'invalid-config': return 'The people directory settings are not valid — check the URL in Settings → People directory.'
    case 'invalid-email': return 'Enter a valid email address to look it up.'
    case 'consent-required': return consentWords['people-directory'].refusal(host)
    case 'token-origin-mismatch': return `The token on this device was saved for another address — save it again for ${host}.`
    case 'not-found': return `${host} has no entry for this email.`
    case 'unauthorized': return `${host} refused the lookup (${response.status ?? 401}) — check the token saved on this device.`
    case 'http-error': return `${host} answered with an error (${response.status ?? 'unknown status'}).`
    case 'redirect': return `${host} tried to redirect the lookup; redirects are not followed.`
    case 'timeout': return `${host} did not answer within ${Math.round((timeoutMs ?? 0) / 1000) || 'the'} seconds.`
    case 'malformed-json': return `${host} did not answer with JSON.`
    case 'too-large': return `${host} answered with more data than a lookup accepts.`
    case 'network': return `Unable to reach ${host}.`
    case 'unavailable': return 'People directory lookups are not available on this device.'
  }
}
