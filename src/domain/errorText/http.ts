import type { HttpErrorCode } from './errorCodes'
import { fillErrorText } from './errorTextFill'

/** HTTP sentences. Callers in the HTTP layer import this table; the core does not re-export it. */
export const httpErrorText = {
  'http.timeout': 'It took too long to answer.',
  'http.network-unreachable': "Poutine couldn't reach it.",
  'http.rate-limited': 'The provider is limiting requests. Try again in a moment.',
  'http.rate-limit-wait': 'Rate limited, retrying in {seconds}s',
  'http.rate-limit-hint': 'Rate limited. Try again in {seconds}s.',
} as const satisfies Record<HttpErrorCode, string>

function seconds(ms: number): string {
  return String(Math.max(0, Math.ceil(ms / 1000)))
}

/** The line shown while the one retry layer waits out a Retry-After of at most 60s (AI12). */
export function rateLimitRetryNotice(waitMs: number): string {
  return fillErrorText(httpErrorText['http.rate-limit-wait'], { seconds: seconds(waitMs) })
}

/** The line shown when Retry-After is over 60s and the call fails at once (AI12). */
export function rateLimitHintNotice(hintMs: number): string {
  return fillErrorText(httpErrorText['http.rate-limit-hint'], { seconds: seconds(hintMs) })
}

/**
 * V9: the one place a connection failure is worded. `ServerConnectionError` (src/services/aiCore.ts)
 * and a settings address check take their text from here; nothing else writes "Unable to connect".
 */
const serverUnreachablePrefix = 'Unable to connect to {server} at '
const serverUnreachable = `${serverUnreachablePrefix}{url}: {cause}`
const serverOffline = "You're offline, so Poutine couldn't reach {server}."
const addressUnreachable = 'Unable to connect to {url}.'

/** The text of a failed connection to `server` at `url`; offline says so instead of the raw cause. */
export function serverUnreachableMessage(options: { server: string; url: string; cause: string; offline: boolean }): string {
  const { offline, ...params } = options
  return fillErrorText(offline ? serverOffline : serverUnreachable, params)
}

/** A connection check of `url` that failed without a reason of its own. */
export function addressUnreachableMessage(url: string): string {
  return fillErrorText(addressUnreachable, { url })
}

/** Whether `text` is a failed connection to `server` (a queue pauses on it instead of failing each item). */
export function isServerUnreachableMessage(text: string, server: string): boolean {
  return text.startsWith(fillErrorText(serverUnreachablePrefix, { server }))
    || text.includes(fillErrorText(serverOffline, { server }))
}
