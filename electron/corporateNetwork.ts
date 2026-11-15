/**
 * The one owner of how Poutine's children and Node-side clients reach the network on a
 * managed Mac (docs/technical-guide.md "Corporate networks"): the proxy the system settings
 * (or a PAC file) name for a URL, and the company root CAs the macOS trust settings add.
 *
 * Main's own HTTP clients already get both from Chromium (electron/fetchOnlySession.ts).
 * What is left is everything that is not Chromium: the coding-agent CLIs (Bun, Node, Rust),
 * the sandboxed Claude CLI's CONNECT proxy, and libgit2's remote sync. An app opened from
 * the Finder inherits no shell `HTTPS_PROXY` or `NODE_EXTRA_CA_CERTS`, so this resolves them
 * from the system instead. A variable the user set themselves always wins.
 */
import { join } from 'node:path'
import { loopbackNoProxyHosts } from '../src/domain/loopbackUrl'
import { ensurePrivateDirectory, writeFileAtomicSync } from './atomicWrite'

/** Where requests to one URL go: an http(s) proxy URL, or null for a direct connection. */
export type SystemProxy = string | null

/** PEM files for children: `extra` is the system-trusted CAs alone, `full` is those plus Node's bundled roots. */
export type CaBundleFiles = { extra: string; full: string }

export type CorporateNetwork = { proxy: SystemProxy; caBundle: CaBundleFiles | null }

/**
 * The first usable entry of a Chromium proxy answer (`session.resolveProxy`, PAC syntax:
 * `PROXY host:port; HTTPS host:port; DIRECT`). SOCKS entries are skipped: the CLIs'
 * `HTTPS_PROXY` support is http(s) CONNECT only. DIRECT before any proxy is a direct connection.
 */
export function proxyFromResolution(resolution: string): SystemProxy {
  for (const raw of resolution.split(';')) {
    const [kind = '', target = ''] = raw.trim().split(/\s+/u)
    const scheme = kind.toUpperCase()
    if (scheme === 'DIRECT') return null
    if ((scheme === 'PROXY' || scheme === 'HTTP' || scheme === 'HTTPS') && /^[^\s/]+:\d+$/u.test(target)) {
      return `${scheme === 'HTTPS' ? 'https' : 'http'}://${target}`
    }
  }
  return null
}

/** `NO_PROXY` with the loopback names added: a child's local MCP bridge and model proxy must never go out through the company proxy. */
export function noProxyWithLoopback(current: string | undefined): string {
  const entries = (current ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
  for (const host of loopbackNoProxyHosts) if (!entries.includes(host)) entries.push(host)
  return entries.join(',')
}

const proxyNames = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']

/**
 * A child's environment with the system proxy and company CAs filled in where the user set
 * none. A user's own proxy variable (any spelling) or CA variable is kept as is.
 */
export function withCorporateNetwork(env: Record<string, string>, network: CorporateNetwork): Record<string, string> {
  const next = { ...env }
  if (network.proxy && !proxyNames.some((name) => next[name])) {
    next.HTTPS_PROXY = network.proxy
    next.HTTP_PROXY = network.proxy
    next.NO_PROXY = noProxyWithLoopback(next.NO_PROXY ?? next.no_proxy)
  }
  if (network.caBundle) {
    next.NODE_EXTRA_CA_CERTS ??= network.caBundle.extra
    next.SSL_CERT_FILE ??= network.caBundle.full
  }
  return next
}

/**
 * Writes the CA bundles into `dir` when the system trust settings add any CA (a company
 * root deployed by MDM, or one the user trusted), else null. `system` and `bundled` are
 * `tls.getCACertificates('system' | 'bundled')`.
 */
export function writeCaBundles(dir: string, certificates: { system: readonly string[]; bundled: readonly string[] }): CaBundleFiles | null {
  if (certificates.system.length === 0) return null
  ensurePrivateDirectory(dir)
  const pem = (list: readonly string[]) => `${list.map((cert) => cert.trim()).join('\n')}\n`
  const files = { extra: join(dir, 'system-ca.pem'), full: join(dir, 'all-ca.pem') }
  writeFileAtomicSync(files.extra, pem(certificates.system), { mode: 0o644 })
  writeFileAtomicSync(files.full, pem([...certificates.bundled, ...certificates.system]), { mode: 0o644 })
  return files
}

export type CorporateNetworkDeps = {
  /** Chromium's PAC-syntax answer for a URL (a session's `resolveProxy`). */
  resolveProxy: (url: string) => Promise<string>
  /** The CA bundles, written once on first use. */
  caBundle: () => CaBundleFiles | null
}

/** The proxy and CA files for one destination. A failed proxy lookup is a direct connection. */
export function createCorporateNetwork(deps: CorporateNetworkDeps): { forUrl: (url: string) => Promise<CorporateNetwork> } {
  let bundle: { files: CaBundleFiles | null } | null = null
  return {
    async forUrl(url) {
      bundle ??= { files: deps.caBundle() }
      let proxy: SystemProxy = null
      try {
        proxy = proxyFromResolution(await deps.resolveProxy(url))
      } catch {
        // best-effort: no answer from Chromium: connect directly.
      }
      return { proxy, caBundle: bundle.files }
    },
  }
}
