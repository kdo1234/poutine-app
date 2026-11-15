import { isPrivateNetworkHostname, isStrictLoopbackHostname } from './loopbackUrl'

/** A private-network http(s) origin, or null for loopback, a public host, or anything else. */
export function connectOrigin(raw: string): string | null {
  const text = raw.trim()
  if (!URL.canParse(text)) return null
  const url = new URL(text)
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
  const hostname = url.hostname.toLowerCase()
  if (isStrictLoopbackHostname(hostname) || !isPrivateNetworkHostname(hostname)) return null
  // CSP host-sources take DNS names and IPv4 literals only.
  if (!/^[a-z0-9.-]+$/u.test(hostname)) return null
  return url.origin
}
