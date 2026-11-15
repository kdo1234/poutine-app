/**
 * Local CONNECT proxy for the sandboxed Claude Code CLI (SEC-3).
 *
 * Seatbelt cannot reliably name a remote host (a rule written for a DNS name
 * does not match the address the stack connects to). The profile allows TCP
 * to loopback on two ports only: this proxy's, and the run's own MCP server's,
 * which the CLI dials directly (`NO_PROXY` names it, electron/claudeSandboxLaunch.ts),
 * so a loopback CONNECT here is refused. The proxy tunnels TLS only to the model
 * hosts named here, and only on port 443. A base URL on any other port is
 * ignored. A host that is — or that resolves only to — a loopback, unspecified,
 * link-local, or private address is refused before a socket is opened, with one
 * exception: the host of the user's own `ANTHROPIC_BASE_URL` (a company's internal
 * model gateway) may be a private address, never a loopback, link-local or
 * unspecified one. On a network where the system names a proxy
 * (electron/corporateNetwork.ts), the tunnel goes through that proxy with a CONNECT
 * of its own, and the proxy resolves the host. The proxy does not inspect the bytes.
 * The profile is not network-free.
 */
import { lookup } from 'node:dns/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { BlockList, connect as netConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { compareCodePoints } from '../src/domain/compareCodePoints'

const defaultModelHost = 'api.anthropic.com'

/** One resolved address. `family` is 4 or 6. */
type ClaudeResolvedAddress = { address: string; family: 4 | 6 }

/** Resolves a hostname. Tests pass a stub so a forbidden answer never opens a socket. */
export type ClaudeHostLookup = (host: string) => Promise<readonly ClaudeResolvedAddress[]>

/** Never a model host, whoever names it. */
const forbiddenTargets = new BlockList()
// 0/8 is "this network" (unspecified), not a model host. 127/8 is loopback.
forbiddenTargets.addSubnet('0.0.0.0', 8, 'ipv4')
forbiddenTargets.addSubnet('127.0.0.0', 8, 'ipv4')
forbiddenTargets.addSubnet('169.254.0.0', 16, 'ipv4')
forbiddenTargets.addAddress('::', 'ipv6')
forbiddenTargets.addAddress('::1', 'ipv6')
forbiddenTargets.addSubnet('fe80::', 10, 'ipv6')
/** Private ranges: allowed only for the user's own base URL host (`allowPrivate`). */
const privateTargets = new BlockList()
privateTargets.addSubnet('10.0.0.0', 8, 'ipv4')
privateTargets.addSubnet('172.16.0.0', 12, 'ipv4')
privateTargets.addSubnet('192.168.0.0', 16, 'ipv4')
privateTargets.addSubnet('fc00::', 7, 'ipv6')

function blockedAddress(address: string, family: 'ipv4' | 'ipv6', allowPrivate: boolean): boolean {
  return forbiddenTargets.check(address, family) || (!allowPrivate && privateTargets.check(address, family))
}

function bareHost(host: string): string {
  const name = host.trim().toLowerCase()
  return name.startsWith('[') && name.endsWith(']') && name.length > 2 ? name.slice(1, -1) : name
}

/** One IPv4 piece, the way the URL parser accepts it: decimal, hex (`0x`), or octal (`0177`). */
function ipv4Number(piece: string): number | null {
  if (/^0x[0-9a-f]*$/iu.test(piece)) {
    const hex = piece.slice(2)
    const value = hex ? Number.parseInt(hex, 16) : 0
    return Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : null
  }
  if (/^0[0-7]+$/u.test(piece)) {
    const value = Number.parseInt(piece, 8)
    return Number.isInteger(value) && value <= 0xffffffff ? value : null
  }
  if (!/^\d+$/u.test(piece) || (piece.length > 1 && piece.startsWith('0'))) return null
  const value = Number(piece)
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : null
}

/** inet_aton-style IPv4, including short forms such as `127.1` and a dotted `::ffff:` prefix. */
function parseIPv4(host: string): [number, number, number, number] | null {
  const lowered = host.toLowerCase()
  const text = lowered.startsWith('::ffff:') ? lowered.slice('::ffff:'.length) : lowered
  const pieces = text.split('.')
  if (pieces.length < 1 || pieces.length > 4) return null
  const nums: number[] = []
  for (const piece of pieces) {
    const value = ipv4Number(piece)
    if (value === null) return null
    nums.push(value)
  }
  if (pieces.length === 4) {
    if (nums.some((num) => num > 255)) return null
    return nums as [number, number, number, number]
  }
  if (pieces.length === 1) {
    const value = nums[0] ?? 0
    return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
  }
  if (pieces.length === 2) {
    const rest = nums[1] ?? 0
    if ((nums[0] ?? 0) > 255 || rest > 0xffffff) return null
    return [nums[0] ?? 0, (rest >>> 16) & 255, (rest >>> 8) & 255, rest & 255]
  }
  const rest = nums[2] ?? 0
  if ((nums[0] ?? 0) > 255 || (nums[1] ?? 0) > 255 || rest > 0xffff) return null
  return [nums[0] ?? 0, nums[1] ?? 0, (rest >>> 8) & 255, rest & 255]
}

function canonicalLiteral(host: string): string | null {
  const name = bareHost(host)
  if (isIP(name) === 4 || isIP(name) === 6) return name
  const ipv4 = parseIPv4(name)
  return ipv4 ? ipv4.join('.') : null
}

/**
 * Loopback, unspecified, link-local, and (unless `allowPrivate`) private addresses,
 * including IPv4-mapped forms. Not hostnames.
 */
function isBlockedClaudeModelHost(host: string, allowPrivate = false): boolean {
  const name = bareHost(host)
  if (name === 'localhost') return true
  const kind = isIP(name)
  if (kind === 4 || kind === 6) return blockedAddress(name, kind === 6 ? 'ipv6' : 'ipv4', allowPrivate)
  const ipv4 = parseIPv4(name)
  if (!ipv4) return false
  return blockedAddress(ipv4.join('.'), 'ipv4', allowPrivate)
}

/** The default host is held to the full rule; any other allowed host came from the user's base URL. */
function privateAllowedFor(host: string): boolean {
  return bareHost(host) !== defaultModelHost
}

async function lookupHostAddresses(host: string): Promise<readonly ClaudeResolvedAddress[]> {
  const records = await lookup(host, { all: true, verbatim: true })
  return records.map((record) => ({ address: record.address, family: record.family === 6 ? 6 : 4 }))
}

/**
 * An address the proxy may open, or null when the host is forbidden or every
 * resolved address is. A lookup failure is null so nothing is opened.
 * A mix connects to a public address only.
 */
export async function claudeUpstreamAddress(host: string, resolveHost: ClaudeHostLookup = lookupHostAddresses, allowPrivate = false): Promise<string | null> {
  if (isBlockedClaudeModelHost(host, allowPrivate)) return null
  const literal = canonicalLiteral(host)
  if (literal) return literal
  let records: readonly ClaudeResolvedAddress[]
  try {
    records = await resolveHost(bareHost(host))
  } catch {
    // best-effort: a lookup failure opens nothing
    return null
  }
  const usable = records.filter((record) => !isBlockedClaudeModelHost(record.address, allowPrivate))
  if (records.length === 0 || usable.length === 0) return null
  return usable[0]?.address ?? null
}

/** True when a name's answers are only blocked addresses. A lookup failure is not that. */
async function resolvesOnlyToBlocked(host: string, resolveHost: ClaudeHostLookup, allowPrivate: boolean): Promise<boolean> {
  if (isBlockedClaudeModelHost(host, allowPrivate) || canonicalLiteral(host)) return isBlockedClaudeModelHost(host, allowPrivate)
  try {
    const records = await resolveHost(bareHost(host))
    return records.length > 0 && records.every((record) => isBlockedClaudeModelHost(record.address, allowPrivate))
  } catch {
    // best-effort: a lookup failure is not a blocked-only answer
    return false
  }
}

/**
 * Hosts the proxy may connect to. `ANTHROPIC_BASE_URL` adds its https host on port 443
 * (a private address is allowed for it: a company gateway); nothing else does.
 */
export async function claudeModelHosts(env: Record<string, string | undefined>, resolveHost: ClaudeHostLookup = lookupHostAddresses): Promise<string[]> {
  const hosts = new Set<string>([defaultModelHost])
  const raw = env.ANTHROPIC_BASE_URL
  if (raw) {
    try {
      const url = new URL(raw)
      const host = url.hostname.toLowerCase()
      // An empty port is the https default, 443. Any other explicit port is refused.
      const portOk = url.port === '' || url.port === '443'
      if (url.protocol === 'https:' && host && portOk && !await resolvesOnlyToBlocked(host, resolveHost, true)) hosts.add(host)
    } catch {
      // best-effort: an unparseable base URL adds no host.
    }
  }
  return [...hosts].sort(compareCodePoints)
}

function connectTarget(raw: string): { host: string; port: number } | null {
  const match = /^\[([^\]]+)\]:(\d+)$/u.exec(raw) ?? /^([^:]+):(\d+)$/u.exec(raw)
  if (!match?.[1] || !match[2]) return null
  const port = Number(match[2])
  if (!Number.isInteger(port)) return null
  return { host: match[1], port }
}

function refuse(socket: Socket): void {
  if (!socket.destroyed) socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
}

function tunnel(socket: Socket, upstream: Socket): void {
  const fail = () => {
    if (!socket.destroyed) socket.end()
    if (!upstream.destroyed) upstream.destroy()
  }
  upstream.on('error', fail)
  socket.on('error', fail)
}

/** The company proxy the tunnels go through, from the run's environment, and the hosts it skips. */
export type ClaudeUpstreamProxy = { url: URL; noProxy: readonly string[] }

/**
 * The http(s) proxy a run's environment names (`HTTPS_PROXY`, then `ALL_PROXY`, either
 * spelling), or null. `NO_PROXY` entries are hosts or domain suffixes; `*` turns the proxy off.
 */
export function claudeUpstreamProxy(env: Record<string, string | undefined>): ClaudeUpstreamProxy | null {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    // best-effort: a URL that does not parse is refused
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
  const noProxy = (env.NO_PROXY ?? env.no_proxy ?? '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean)
  if (noProxy.includes('*')) return null
  return { url, noProxy }
}

function bypassesProxy(upstream: ClaudeUpstreamProxy, host: string): boolean {
  const name = bareHost(host)
  return upstream.noProxy.some((entry) => {
    const suffix = entry.replace(/^\*?\./u, '')
    return name === suffix || name.endsWith(`.${suffix}`)
  })
}

function hostAuthority(target: { host: string; port: number }): string {
  const name = bareHost(target.host)
  return `${name.includes(':') ? `[${name}]` : name}:${target.port}`
}

/** A socket tunnelled to `target` through the company proxy's own CONNECT; rejects unless the proxy answers 200. */
function connectThroughProxy(upstream: ClaudeUpstreamProxy, target: { host: string; port: number }): Promise<Socket> {
  const { url } = upstream
  const secure = url.protocol === 'https:'
  const port = Number(url.port) || (secure ? 443 : 80)
  const authority = hostAuthority(target)
  const credentials = url.username ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}` : null
  const authorization = credentials ? `Proxy-Authorization: Basic ${Buffer.from(credentials).toString('base64')}\r\n` : ''
  return new Promise((resolve, reject) => {
    const socket: Socket = secure ? tlsConnect({ host: url.hostname, port, servername: url.hostname }) : netConnect(port, url.hostname)
    let head = Buffer.alloc(0)
    const fail = (error: Error) => {
      socket.destroy()
      reject(error)
    }
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) {
        if (head.length > 16_384) fail(new Error('The proxy sent no answer to the tunnel request.'))
        return
      }
      socket.off('data', onData)
      socket.off('error', fail)
      socket.pause()
      const status = /^HTTP\/1\.[01] (\d{3})/u.exec(head.subarray(0, end).toString('latin1'))?.[1]
      if (status !== '200') {
        fail(new Error(`The proxy refused the tunnel (HTTP ${status ?? 'answer unreadable'}).`))
        return
      }
      const rest = head.subarray(end + 4)
      if (rest.length > 0) socket.unshift(rest)
      resolve(socket)
    }
    socket.on('error', fail)
    socket.on('data', onData)
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${authorization}\r\n`)
    })
  })
}

function established(socket: Socket, upstream: Socket): void {
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  socket.pipe(upstream)
  upstream.pipe(socket)
}

export function startClaudeConnectProxy(
  allowedHosts: readonly string[],
  resolveHost: ClaudeHostLookup = lookupHostAddresses,
  upstreamProxy: ClaudeUpstreamProxy | null = null,
): Promise<{ port: number; close: () => Promise<void> }> {
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()))
  const server = createServer((_request, response) => {
    response.writeHead(405)
    response.end()
  })
  const onConnect = (request: IncomingMessage, clientSocket: Socket) => {
    const socket = clientSocket
    const remote = socket.remoteAddress
    const target = connectTarget(request.url ?? '')
    const host = target?.host ?? ''
    if ((remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1') || !target || target.port !== 443 || isBlockedClaudeModelHost(host, privateAllowedFor(host)) || !allowed.has(host.toLowerCase())) {
      refuse(socket)
      return
    }
    const destination = target
    void (async () => {
      try {
        const allowPrivate = privateAllowedFor(destination.host)
        if (upstreamProxy && !bypassesProxy(upstreamProxy, destination.host)) {
          // The company proxy resolves the name; a lookup here may fail on such a network,
          // but a name it does resolve only to forbidden addresses is still refused.
          if (await resolvesOnlyToBlocked(destination.host, resolveHost, allowPrivate)) {
            refuse(socket)
            return
          }
          // best-effort: a proxy connection that fails is no upstream
          const upstream = await connectThroughProxy(upstreamProxy, destination).catch(() => null)
          if (!upstream) {
            if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
            return
          }
          tunnel(socket, upstream)
          established(socket, upstream)
          return
        }
        const address = await claudeUpstreamAddress(destination.host, resolveHost, allowPrivate)
        if (!address) {
          refuse(socket)
          return
        }
        const upstream = netConnect(destination.port, address, () => established(socket, upstream))
        tunnel(socket, upstream)
      } catch {
        if (!socket.destroyed) socket.end()
      }
    })()
  }
  server.on('connect', onConnect as (request: IncomingMessage, socket: unknown) => void)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      resolve({
        port,
        close: () => new Promise((done) => {
          server.close(() => done())
        }),
      })
    })
  })
}
