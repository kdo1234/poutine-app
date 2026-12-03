/**
 * The Docker registry token challenge (the Bearer flow of the registry token spec) for the
 * component installer: a registry mirror answers 401 with
 * `WWW-Authenticate: Bearer realm="...",service="...",scope="..."`; the client fetches a
 * token from the realm and retries the request once with it.
 *
 * Rules (SEC-1): the realm is https, or strict loopback http for a loopback mirror or a test
 * server. The saved source credential goes to the realm only when the realm is on the origin
 * the credential is bound to; any other realm is asked anonymously. The realm is never
 * followed through a redirect. The token is returned to the caller, which sends it only to the
 * origin that issued the challenge. Neither the credential nor the token is logged or put in
 * an error message.
 */
import { decodeJsonOrThrow, isShape, isString } from '../../src/domain/jsonDecode'
import { isStrictLoopbackUrl } from '../../src/domain/loopbackUrl'
import { errorMessage, isAbortError } from '../../src/domain/errors'
import { ComponentError } from './componentErrors'
import type { SourceAuth } from './componentSources'

type ComponentFetch = (url: string, init?: RequestInit) => Promise<Response>

type BearerChallenge = { realm: string; service?: string; scope?: string }

// A name starts where no name character precedes it, so a long run of letters with no `=` is read once, not again from each letter.
const challengeParam = /(?<![a-z_])([a-z_]+)=(?:"([^"]*)"|([^\s",]+))/giu

/** The Bearer challenge in a `WWW-Authenticate` value, or null when it is another scheme or has no realm. */
export function parseBearerChallenge(header: string | null): BearerChallenge | null {
  if (!header) return null
  const start = header.search(/\bBearer\s/iu)
  if (start < 0) return null
  const params: Record<string, string> = {}
  for (const match of header.slice(start + 'Bearer'.length).matchAll(challengeParam)) {
    const name = (match[1] ?? '').toLowerCase()
    if (!(name in params)) params[name] = match[2] ?? match[3] ?? ''
  }
  if (!params.realm) return null
  return { realm: params.realm, ...(params.service ? { service: params.service } : {}), ...(params.scope ? { scope: params.scope } : {}) }
}

function realmUrl(challenge: BearerChallenge): URL {
  let url: URL
  try {
    url = new URL(challenge.realm)
  } catch {
    // best-effort: a realm that does not parse is the refusal
    throw new ComponentError('download', 'The registry sent a token address that is not a URL.')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isStrictLoopbackUrl(url))) {
    throw new ComponentError('download', `The registry's token service must use https (refused ${url.origin}).`)
  }
  if (url.username || url.password) throw new ComponentError('download', 'The registry sent a token address with credentials in it.')
  if (challenge.service) url.searchParams.set('service', challenge.service)
  if (challenge.scope) url.searchParams.set('scope', challenge.scope)
  return url
}

const tokenReply = isShape<{ token?: string; access_token?: string }>({
  token: (value): value is string | undefined => value === undefined || isString(value),
  access_token: (value): value is string | undefined => value === undefined || isString(value),
})

/**
 * A registry token for `challenge`: from the realm with `auth` when the realm shares the
 * credential's origin, anonymous otherwise.
 */
export async function fetchRegistryToken(challenge: BearerChallenge, fetchImpl: ComponentFetch, auth: SourceAuth | null | undefined, signal: AbortSignal | undefined): Promise<string> {
  const url = realmUrl(challenge)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (auth && auth.origin === url.origin) headers.authorization = auth.authorization
  let response: Response
  try {
    response = await fetchImpl(url.toString(), { method: 'GET', headers, credentials: 'omit', redirect: 'manual', ...(signal ? { signal } : {}) })
  } catch (error) {
    if (isAbortError(error, signal)) throw error
    throw new ComponentError('download', `Getting a token from ${url.host} failed: ${errorMessage(error)}`)
  }
  if (response.status !== 200) {
    // best-effort: cancelling an unused body is cleanup
    await response.body?.cancel().catch(() => undefined)
    throw new ComponentError('download', `${url.host} refused to give a registry token (${response.status}).`)
  }
  let reply: { token?: string; access_token?: string }
  try {
    reply = decodeJsonOrThrow(await response.text(), tokenReply)
  } catch {
    // best-effort: an unreadable token reply is the refusal below
    throw new ComponentError('download', `${url.host} answered with a token reply that could not be read.`)
  }
  const token = reply.token || reply.access_token
  if (!token) throw new ComponentError('download', `${url.host} answered without a token.`)
  return token
}
