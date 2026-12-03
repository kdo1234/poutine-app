/**
 * The one owner of "is this host this device / this network?" for both the
 * renderer and the Electron main process.
 *
 * Two loopback flavours:
 *   - `isLoopbackHostname` (lenient, UX): localhost, `*.localhost`, 127/8,
 *     ::1, IPv4-mapped 127/8. Use it for labels and "manage this device's
 *     Ollama" style decisions.
 *   - `isStrictLoopbackHostname` (security): only the literal `localhost`,
 *     127/8 IPv4 literals and `::1`. `*.localhost` is excluded because Node's
 *     resolver (main-process fetch) does not pin it to loopback. Use it — and
 *     the helpers built on it — wherever a credential, secret or trust decision
 *     depends on the answer.
 *
 * Private LAN (`isPrivateNetworkHostname`) is separate from loopback.
 */

function bareHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/gu, '')
}

/** The loopback host name: the one host a Seatbelt network rule may name besides `*`. */
export const loopbackHostName = 'localhost'

/** This device's names as a `NO_PROXY` list spells them: a child's loopback traffic never goes out through a proxy. */
export const loopbackNoProxyHosts: readonly string[] = [loopbackHostName, '127.0.0.1', '::1']

/** IPv4 loopback. Windows binds the agent bridge here so it is not reachable from the LAN. */
export const loopbackIpv4: string = loopbackNoProxyHosts[1] ?? loopbackHostName

const ipv4LoopbackPattern = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u

/** Loopback = this device: localhost, *.localhost, 127.0.0.0/8, ::1 (and IPv4-mapped 127/8). Lenient; not for trust decisions. */
export function isLoopbackHostname(hostname: string): boolean {
  const name = bareHostname(hostname)
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  if (name === '::1' || name === '0:0:0:0:0:0:0:1') return true
  if (ipv4LoopbackPattern.test(name)) return true
  return /^::ffff:127\./u.test(name) || /^::ffff:7f[0-9a-f]{2}:/u.test(name)
}

/** Strict loopback for security decisions: `localhost`, a 127/8 IPv4 literal, or `::1`. */
export function isStrictLoopbackHostname(hostname: string): boolean {
  const name = bareHostname(hostname)
  return name === 'localhost' || name === '::1' || ipv4LoopbackPattern.test(name)
}

/** An http(s) URL whose host is strict loopback. Unparseable input is not loopback. */
export function isStrictLoopbackUrl(raw: string | URL): boolean {
  let url: URL
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw
  } catch {
    // best-effort: text that is not a URL is not a loopback address
    return false
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && isStrictLoopbackHostname(url.hostname)
}

/** A connected socket's remote address is this device (`net.Socket.remoteAddress`). */
export function isLoopbackSocketAddress(address: string | undefined): boolean {
  if (!address) return false
  return address === '::1' || ipv4LoopbackPattern.test(address) || /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(address)
}

/** `{ host: 'name:port', loopback }` (lenient loopback); an unparseable URL counts as remote (never silently local). */
export function urlHost(url: string): { host: string; loopback: boolean } {
  try {
    const parsed = new URL(url)
    return { host: parsed.host, loopback: isLoopbackHostname(parsed.hostname) }
  } catch {
    return { host: url.trim(), loopback: false }
  }
}

/** Private LAN hosts: RFC 1918 (10/8, 172.16/12, 192.168/16), link-local
 *  169.254/16, CGNAT/Tailscale 100.64/10, IPv6 ULA fc00::/7 and link-local
 *  fe80::/10, and mDNS `*.local` names. Loopback is separate. */
export function isPrivateNetworkHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host.endsWith('.local')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    return a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 169 && b === 254)
      || (a === 100 && b >= 64 && b <= 127)
  }
  const ipv6 = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : ''
  return /^f[cd][0-9a-f]{0,2}:/u.test(ipv6) || /^fe[89ab][0-9a-f]?:/u.test(ipv6)
}

/**
 * Transport rule for sending credentials: https anywhere; plain http only to a
 * strict-loopback or private-LAN host. Anything else (other schemes,
 * unparseable input) is refused.
 */
export function credentialTransportAllowed(raw: string | URL): boolean {
  let url: URL
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw
  } catch {
    // best-effort: unparseable input is refused for credential transport
    return false
  }
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && (isStrictLoopbackHostname(url.hostname) || isPrivateNetworkHostname(url.hostname))
}
