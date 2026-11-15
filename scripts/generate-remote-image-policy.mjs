#!/usr/bin/env node
/**
 * Single source of truth for the remote-image host block (SEC-2, RULE-1):
 * shared/contracts/remote-image/url-policy.json `hostBlock`.
 *
 * Writes the TypeScript and Swift checkers. Neither resolves DNS: iOS cannot
 * see the address a name resolves to before URLSession connects. The Mac checks
 * that address in electron/remoteImageIpc.ts.
 *
 * Run `npm run remote-image:generate` after editing the JSON;
 * `npm run remote-image:check` (part of generated:check) fails if an output is stale.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeOrCheckGenerated } from './lib/writeOrCheckOutputs.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = 'shared/contracts/remote-image/url-policy.json'
const tsPath = path.join(repoRoot, 'src/domain/remoteImageHost.generated.ts')
const swiftPath = path.join(repoRoot, 'swift/PoutineSyncCore/Sources/PoutineSyncCore/RemoteImageHost.generated.swift')

const nameMatches = new Set(['exact', 'suffix', 'single-label', 'incomplete-numeric'])

function fail(message) {
  console.error(`${source}: ${message}`)
  process.exit(1)
}

function loadPolicy() {
  const policy = JSON.parse(fs.readFileSync(path.join(repoRoot, source), 'utf8'))
  const block = policy.hostBlock
  if (!block || typeof block !== 'object') fail('hostBlock is missing')
  const keys = Object.keys(block)
  for (const key of keys) {
    if (!['note', 'ipv4Mapped', 'names', 'cidrs'].includes(key)) fail(`hostBlock.${key} is not a host-block key`)
  }
  if (typeof block.note !== 'string' || block.note.includes('\n') || !block.note.includes('does not resolve DNS')) {
    fail('hostBlock.note must be one line and say the check does not resolve DNS')
  }
  if (typeof block.ipv4Mapped !== 'boolean') fail('hostBlock.ipv4Mapped must be a boolean')
  if (!Array.isArray(block.names) || block.names.length === 0) fail('hostBlock.names must list the name rules')
  for (const rule of block.names) {
    if (!rule || typeof rule !== 'object' || !nameMatches.has(rule.match)) fail(`unknown name rule ${JSON.stringify(rule)}`)
    if (rule.match === 'exact' || rule.match === 'suffix') {
      if (typeof rule.value !== 'string' || rule.value !== rule.value.toLowerCase() || rule.value.length === 0) {
        fail(`${rule.match} needs a lowercase value`)
      }
    }
    if (rule.match === 'suffix' && !rule.value.startsWith('.')) fail(`suffix ${rule.value} must start with a dot`)
    if ((rule.match === 'single-label' || rule.match === 'incomplete-numeric') && rule.value !== undefined) {
      fail(`${rule.match} takes no value`)
    }
  }
  if (!Array.isArray(block.cidrs) || block.cidrs.length === 0) fail('hostBlock.cidrs must list the CIDRs')
  return policy
}

function parseIpv6(host) {
  if (!host.includes(':') || host.includes('%')) return null
  const halves = host.split('::')
  if (halves.length > 2) return null
  const side = (text) => {
    if (text === '') return []
    const parts = []
    for (const part of text.split(':')) {
      if (!/^[0-9a-f]{1,4}$/u.test(part)) return null
      parts.push(Number.parseInt(part, 16))
    }
    return parts
  }
  if (halves.length === 1) {
    const parts = side(host)
    return parts && parts.length === 8 ? parts : null
  }
  const left = side(halves[0])
  const right = side(halves[1])
  if (!left || !right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...Array(missing).fill(0), ...right]
}

function parseCidr(cidr) {
  const slash = cidr.lastIndexOf('/')
  if (slash <= 0) fail(`cidr ${cidr} needs a prefix length`)
  const addr = cidr.slice(0, slash)
  const bits = Number(cidr.slice(slash + 1))
  if (!Number.isInteger(bits)) fail(`cidr ${cidr} has a bad prefix length`)
  if (addr.includes(':')) {
    const parts = parseIpv6(addr)
    if (!parts || bits < 0 || bits > 128) fail(`cidr ${cidr} is not an IPv6 prefix`)
    return { family: 'v6', parts, bits }
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(addr)
  if (!match || bits < 0 || bits > 32) fail(`cidr ${cidr} is not an IPv4 prefix`)
  const octets = match.slice(1).map((part) => Number(part))
  if (octets.some((part) => part > 255)) fail(`cidr ${cidr} has an octet over 255`)
  return { family: 'v4', octets, bits }
}

function v4Matches(octets, base, bits) {
  let left = bits
  for (let index = 0; index < 4; index += 1) {
    if (left <= 0) return true
    const take = Math.min(8, left)
    const value = octets[index]
    const network = base[index]
    if (value === undefined || network === undefined) return false
    if (take === 8) {
      if (value !== network) return false
    } else {
      const mask = (0xff << (8 - take)) & 0xff
      if ((value & mask) !== (network & mask)) return false
    }
    left -= take
  }
  return true
}

function v6Matches(parts, base, bits) {
  let left = bits
  for (let index = 0; index < 8; index += 1) {
    if (left <= 0) return true
    const take = Math.min(16, left)
    const value = parts[index]
    const network = base[index]
    if (value === undefined || network === undefined) return false
    if (take === 16) {
      if (value !== network) return false
    } else {
      const mask = (0xffff << (16 - take)) & 0xffff
      if ((value & mask) !== (network & mask)) return false
    }
    left -= take
  }
  return true
}

function quadOctets(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  return match ? match.slice(1).map((part) => Number(part)) : null
}

function mappedIpv4(host) {
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/u.exec(host)
  if (dotted) return dotted[1]
  const parts = parseIpv6(host)
  if (!parts || parts[5] !== 0xffff) return null
  if (parts.slice(0, 5).some((part) => part !== 0)) return null
  const high = parts[6]
  const low = parts[7]
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

function incompleteNumeric(host) {
  if (!/^\d+(\.\d+)*$/u.test(host)) return false
  return !/^\d{1,3}(\.\d{1,3}){3}$/u.test(host)
}

function nameBlocked(host, names) {
  for (const rule of names) {
    if (rule.match === 'exact' && host === rule.value) return true
    if (rule.match === 'suffix' && host.endsWith(rule.value)) return true
    if (rule.match === 'single-label' && !host.includes('.') && !host.includes(':')) return true
    if (rule.match === 'incomplete-numeric' && incompleteNumeric(host)) return true
  }
  return false
}

/** The host check both generated files implement. A blank host is blocked. */
export function remoteImageHostBlocked(rawHost, block) {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[')) host = host.slice(1)
  if (host.endsWith(']')) host = host.slice(0, -1)
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (host.length === 0) return true
  if (block.ipv4Mapped) {
    const mapped = mappedIpv4(host)
    if (mapped !== null) return remoteImageHostBlocked(mapped, block)
  }
  const quad = quadOctets(host)
  if (quad) return block.parsed.some((cidr) => cidr.family === 'v4' && v4Matches(quad, cidr.octets, cidr.bits))
  const v6 = parseIpv6(host)
  if (v6) return block.parsed.some((cidr) => cidr.family === 'v6' && v6Matches(v6, cidr.parts, cidr.bits))
  return nameBlocked(host, block.names)
}

function parseUrl(text) {
  try {
    return new URL(text)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return null
  }
}

function rejection(raw, block) {
  const url = parseUrl(raw.trim())
  if (!url) return 'invalid-url'
  if (url.protocol !== 'https:') return url.protocol === 'http:' ? 'not-https' : 'invalid-url'
  if (url.username || url.password) return 'credentials'
  if (!url.hostname) return 'invalid-url'
  return remoteImageHostBlocked(url.hostname, block) ? 'private-host' : null
}

function checkCases(policy, block) {
  for (const testCase of policy.cases) {
    const got = rejection(testCase.url, block)
    if (got !== testCase.rejection) fail(`case ${JSON.stringify(testCase.url)} is ${got}, not ${JSON.stringify(testCase.rejection)}`)
  }
  const blockedNames = [
    'localhost', 'LOCALHOST', 'localhost.', 'app.localhost', 'printer.local', 'printer.local.', 'nas',
    '1.2.3', '1234', '', '   ',
  ]
  // Address fixtures only. remoteImageHostBlocked compares the host to the policy: it does not resolve DNS or open a socket.
  const blockedAddresses = [
    ['loopback-v4', '127.0.0.1'],
    ['unspecified-v4', '0.0.0.0'],
    ['this-network-v4', '0.1.2.3'],
    ['rfc1918-10', '10.1.2.3'],
    ['rfc1918-172-first', '172.16.0.1'],
    ['rfc1918-172-broadcast', '172.31.255.255'],
    ['rfc1918-192', '192.168.1.10'],
    ['link-local-v4-metadata', '169.254.169.254'],
    ['shared-cgnat-first', '100.64.0.1'],
    ['shared-cgnat-broadcast', '100.127.255.255'],
    ['shared-cgnat', '100.100.1.1'],
    ['loopback-v6', '::1'],
    ['unspecified-v6', '::'],
    ['loopback-v6-brackets', '[::1]'],
    ['unspecified-v6-brackets', '[::]'],
    ['ula-brackets', '[fd12:3456::1]'],
    ['ula-first', 'fd00::1'],
    ['ula-last', 'fdff::1'],
    ['link-local-v6-brackets', '[fe80::1]'],
    ['link-local-v6-last', 'febf::1'],
    ['mapped-rfc1918-192', '::ffff:192.168.1.10'],
    ['mapped-rfc1918-192-brackets', '[::ffff:192.168.1.10]'],
    ['mapped-rfc1918-192-hex', '::ffff:c0a8:10a'],
    ['mapped-rfc1918-192-hex-brackets', '[::ffff:c0a8:10a]'],
    ['mapped-loopback-hex', '::ffff:7f00:1'],
    ['mapped-loopback-dotted', '::ffff:127.0.0.1'],
    ['loopback-v4-invalid-octet', '127.0.0.256'],
  ]
  const allowedNames = ['images.example.com', 'example.com.', 'localhost.com']
  const allowedAddresses = [
    ['outside-rfc1918-172-low', '172.15.0.1'],
    ['outside-rfc1918-172-high', '172.32.0.1'],
    ['outside-cgnat-low', '100.63.0.1'],
    ['outside-cgnat-high', '100.128.0.1'],
    ['outside-rfc1918-192', '192.169.1.1'],
    ['public-fixture-v4', '11.0.0.1'],
    ['public-fixture-v4-b', '1.1.1.1'],
    ['public-fixture-v4-c', '8.8.8.8'],
    ['public-fixture-v4-d', '151.101.1.69'],
    ['public-fixture-v6-brackets', '[2606:4700:4700::1111]'],
    ['public-fixture-v6', '2606:4700:4700::1111'],
    ['mapped-public-fixture-dotted', '::ffff:8.8.8.8'],
    ['mapped-public-fixture-hex', '::ffff:0808:0808'],
    ['outside-link-local-v6', 'fe00::1'],
    ['site-local-v6', 'fec0::1'],
    ['outside-ula-v6', 'fbff::1'],
  ]
  for (const host of blockedNames) {
    if (!remoteImageHostBlocked(host, block)) fail(`${JSON.stringify(host)} must be blocked`)
  }
  for (const [name, host] of blockedAddresses) {
    if (!remoteImageHostBlocked(host, block)) fail(`${name} ${JSON.stringify(host)} must be blocked`)
  }
  for (const host of allowedNames) {
    if (remoteImageHostBlocked(host, block)) fail(`${JSON.stringify(host)} must be allowed`)
  }
  for (const [name, host] of allowedAddresses) {
    if (remoteImageHostBlocked(host, block)) fail(`${name} ${JSON.stringify(host)} must be allowed`)
  }
}

function header(note) {
  return `// Generated by scripts/generate-remote-image-policy.mjs from ${source}.
// Do not edit. ${note}
`
}

function tsNameBody(names) {
  const lines = []
  for (const rule of names) {
    if (rule.match === 'exact') lines.push(`  if (host === ${JSON.stringify(rule.value)}) return true`)
    if (rule.match === 'suffix') lines.push(`  if (host.endsWith(${JSON.stringify(rule.value)})) return true`)
    if (rule.match === 'single-label') lines.push('  if (!host.includes(\'.\') && !host.includes(\':\')) return true')
    if (rule.match === 'incomplete-numeric') lines.push('  if (incompleteNumeric(host)) return true')
  }
  return lines.join('\n')
}

function swiftNameBody(names) {
  const lines = []
  for (const rule of names) {
    if (rule.match === 'exact') lines.push(`    if host == ${JSON.stringify(rule.value)} { return true }`)
    if (rule.match === 'suffix') lines.push(`    if host.hasSuffix(${JSON.stringify(rule.value)}) { return true }`)
    if (rule.match === 'single-label') lines.push('    if !host.contains(".") && !host.contains(":") { return true }')
    if (rule.match === 'incomplete-numeric') lines.push('    if incompleteNumeric(host) { return true }')
  }
  return lines.join('\n')
}

function tsArray(values) {
  return `[${values.join(', ')}]`
}

function emitTs(block) {
  const v4 = block.parsed.filter((cidr) => cidr.family === 'v4')
    .map((cidr) => `  [${tsArray(cidr.octets)}, ${cidr.bits}],`)
  const v6 = block.parsed.filter((cidr) => cidr.family === 'v6')
    .map((cidr) => `  [${tsArray(cidr.parts)}, ${cidr.bits}],`)
  const numeric = block.names.some((rule) => rule.match === 'incomplete-numeric')
    ? `
function incompleteNumeric(host: string): boolean {
  if (!/^\\d+(\\.\\d+)*$/u.test(host)) return false
  return !/^\\d{1,3}(\\.\\d{1,3}){3}$/u.test(host)
}
`
    : ''
  return `${header(block.note)}
type RemoteImageV4 = readonly [number, number, number, number]
type RemoteImageV6 = readonly [number, number, number, number, number, number, number, number]

const ipv4Mapped = ${block.ipv4Mapped}
const v4Cidrs: readonly (readonly [RemoteImageV4, number])[] = [
${v4.join('\n')}
]
const v6Cidrs: readonly (readonly [RemoteImageV6, number])[] = [
${v6.join('\n')}
]
${numeric}
function parseIpv6(host: string): RemoteImageV6 | null {
  if (!host.includes(':') || host.includes('%')) return null
  const halves = host.split('::')
  if (halves.length > 2) return null
  const side = (text: string): number[] | null => {
    if (text === '') return []
    const parts: number[] = []
    for (const part of text.split(':')) {
      if (!/^[0-9a-f]{1,4}$/u.test(part)) return null
      parts.push(Number.parseInt(part, 16))
    }
    return parts
  }
  const leftText = halves[0]
  const rightText = halves[1]
  if (leftText === undefined) return null
  const raw = halves.length === 1 ? side(leftText) : joinHalves(side(leftText), rightText === undefined ? null : side(rightText))
  return asV6(raw)
}

function joinHalves(left: number[] | null, right: number[] | null): number[] | null {
  if (!left || !right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...Array<number>(missing).fill(0), ...right]
}

function asV6(parts: number[] | null): RemoteImageV6 | null {
  if (!parts || parts.length !== 8) return null
  const [a, b, c, d, e, f, g, h] = parts
  if (a === undefined || b === undefined || c === undefined || d === undefined || e === undefined || f === undefined || g === undefined || h === undefined) return null
  return [a, b, c, d, e, f, g, h]
}

function quadOctets(host: string): RemoteImageV4 | null {
  const match = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/u.exec(host)
  if (!match) return null
  const first = Number(match[1])
  const second = Number(match[2])
  const third = Number(match[3])
  const fourth = Number(match[4])
  if (Number.isNaN(first) || Number.isNaN(second) || Number.isNaN(third) || Number.isNaN(fourth)) return null
  return [first, second, third, fourth]
}

function v4Matches(octets: RemoteImageV4, base: RemoteImageV4, bits: number): boolean {
  let left = bits
  for (let index = 0; index < 4; index += 1) {
    if (left <= 0) return true
    const take = Math.min(8, left)
    const value = octets[index]
    const network = base[index]
    if (value === undefined || network === undefined) return false
    if (take === 8) {
      if (value !== network) return false
    } else {
      const mask = (0xff << (8 - take)) & 0xff
      if ((value & mask) !== (network & mask)) return false
    }
    left -= take
  }
  return true
}

function v6Matches(parts: RemoteImageV6, base: RemoteImageV6, bits: number): boolean {
  let left = bits
  for (let index = 0; index < 8; index += 1) {
    if (left <= 0) return true
    const take = Math.min(16, left)
    const value = parts[index]
    const network = base[index]
    if (value === undefined || network === undefined) return false
    if (take === 16) {
      if (value !== network) return false
    } else {
      const mask = (0xffff << (16 - take)) & 0xffff
      if ((value & mask) !== (network & mask)) return false
    }
    left -= take
  }
  return true
}

function mappedIpv4(host: string): string | null {
  const dotted = /^::ffff:(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})$/u.exec(host)
  if (dotted?.[1]) return dotted[1]
  const parts = parseIpv6(host)
  if (!parts || parts[5] !== 0xffff || parts[0] !== 0 || parts[1] !== 0 || parts[2] !== 0 || parts[3] !== 0 || parts[4] !== 0) return null
  const high = parts[6]
  const low = parts[7]
  return String(high >> 8) + '.' + String(high & 0xff) + '.' + String(low >> 8) + '.' + String(low & 0xff)
}

function nameBlocked(host: string): boolean {
${tsNameBody(block.names)}
  return false
}

/** True when a remote image must not be fetched from this host. Does not resolve DNS. A blank host is blocked. */
export function isBlockedRemoteImageHost(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[')) host = host.slice(1)
  if (host.endsWith(']')) host = host.slice(0, -1)
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (host.length === 0) return true
  if (ipv4Mapped) {
    const mapped = mappedIpv4(host)
    if (mapped !== null) return isBlockedRemoteImageHost(mapped)
  }
  const quad = quadOctets(host)
  if (quad) return v4Cidrs.some(([base, bits]) => v4Matches(quad, base, bits))
  const v6 = parseIpv6(host)
  if (v6) return v6Cidrs.some(([base, bits]) => v6Matches(v6, base, bits))
  return nameBlocked(host)
}
`
}

function emitSwift(block) {
  const v4 = block.parsed.filter((cidr) => cidr.family === 'v4')
    .map((cidr) => `    ([${cidr.octets.join(', ')}], ${cidr.bits}),`)
  const v6 = block.parsed.filter((cidr) => cidr.family === 'v6')
    .map((cidr) => `    ([${cidr.parts.join(', ')}], ${cidr.bits}),`)
  const numeric = block.names.some((rule) => rule.match === 'incomplete-numeric')
    ? `
  private static func incompleteNumeric(_ host: String) -> Bool {
    if host.wholeMatch(of: /^\\d+(\\.\\d+)*$/) == nil { return false }
    return host.wholeMatch(of: /^\\d{1,3}(\\.\\d{1,3}){3}$/) == nil
  }
`
    : ''
  return `${header(block.note)}
/// Host block from \`${source}\`. Does not resolve DNS: iOS cannot see the address before URLSession connects.
public enum RemoteImageHostCheck {
  private static let ipv4Mapped = ${block.ipv4Mapped}
  private static let v4Cidrs: [([Int], Int)] = [
${v4.join('\n')}
  ]
  private static let v6Cidrs: [([Int], Int)] = [
${v6.join('\n')}
  ]
${numeric}
  private static func trimmed(_ raw: String) -> String {
    var host = raw
    while let first = host.first, first.isWhitespace { host.removeFirst() }
    while let last = host.last, last.isWhitespace { host.removeLast() }
    return host
  }

  private static func parseIpv6(_ host: String) -> [Int]? {
    if !host.contains(":") || host.contains("%") { return nil }
    let halves = host.split(separator: "::", omittingEmptySubsequences: false)
    if halves.count > 2 { return nil }
    func side(_ text: Substring) -> [Int]? {
      if text.isEmpty { return [] }
      var parts: [Int] = []
      for part in text.split(separator: ":", omittingEmptySubsequences: false) {
        if part.isEmpty || part.count > 4 { return nil }
        var value = 0
        for scalar in part.unicodeScalars {
          let digit: Int
          if scalar.value >= 48 && scalar.value <= 57 { digit = Int(scalar.value) - 48 }
          else if scalar.value >= 97 && scalar.value <= 102 { digit = Int(scalar.value) - 87 }
          else { return nil }
          value = value * 16 + digit
        }
        parts.append(value)
      }
      return parts
    }
    if halves.count == 1 {
      guard let parts = side(halves[0]), parts.count == 8 else { return nil }
      return parts
    }
    guard let left = side(halves[0]), let right = side(halves[1]) else { return nil }
    let missing = 8 - left.count - right.count
    if missing < 1 { return nil }
    return left + Array(repeating: 0, count: missing) + right
  }

  private static func quadOctets(_ host: String) -> [Int]? {
    let groups = host.split(separator: ".", omittingEmptySubsequences: false)
    if groups.count != 4 { return nil }
    var octets: [Int] = []
    for group in groups {
      if group.isEmpty || group.count > 3 { return nil }
      var value = 0
      for scalar in group.unicodeScalars {
        if scalar.value < 48 || scalar.value > 57 { return nil }
        value = value * 10 + Int(scalar.value) - 48
      }
      octets.append(value)
    }
    return octets
  }

  private static func v4Matches(_ octets: [Int], _ base: [Int], _ bits: Int) -> Bool {
    var left = bits
    for index in 0 ..< 4 {
      if left <= 0 { return true }
      let take = min(8, left)
      let value = octets[index]
      let network = base[index]
      if take == 8 {
        if value != network { return false }
      } else {
        let mask = (0xff << (8 - take)) & 0xff
        if (value & mask) != (network & mask) { return false }
      }
      left -= take
    }
    return true
  }

  private static func v6Matches(_ parts: [Int], _ base: [Int], _ bits: Int) -> Bool {
    var left = bits
    for index in 0 ..< 8 {
      if left <= 0 { return true }
      let take = min(16, left)
      let value = parts[index]
      let network = base[index]
      if take == 16 {
        if value != network { return false }
      } else {
        let mask = (0xffff << (16 - take)) & 0xffff
        if (value & mask) != (network & mask) { return false }
      }
      left -= take
    }
    return true
  }

  private static func mappedIpv4(_ host: String) -> String? {
    if host.hasPrefix("::ffff:") {
      let rest = String(host.dropFirst(7))
      if quadOctets(rest) != nil { return rest }
    }
    guard let parts = parseIpv6(host), parts.count == 8 else { return nil }
    if parts[5] != 0xffff || parts[0] != 0 || parts[1] != 0 || parts[2] != 0 || parts[3] != 0 || parts[4] != 0 { return nil }
    let high = parts[6]
    let low = parts[7]
    return "\\(high >> 8).\\(high & 0xff).\\(low >> 8).\\(low & 0xff)"
  }

  private static func nameBlocked(_ host: String) -> Bool {
${swiftNameBody(block.names)}
    return false
  }

  /// True when a remote image must not be fetched from this host. Does not resolve DNS. A blank host is blocked.
  public static func isBlocked(_ rawHost: String) -> Bool {
    var host = trimmed(rawHost).lowercased()
    if host.first == "[" { host.removeFirst() }
    if host.last == "]" { host.removeLast() }
    if host.last == "." { host.removeLast() }
    if host.isEmpty { return true }
    if ipv4Mapped, let mapped = mappedIpv4(host) { return isBlocked(mapped) }
    if let quad = quadOctets(host) { return v4Cidrs.contains { v4Matches(quad, $0.0, $0.1) } }
    if let v6 = parseIpv6(host) { return v6Cidrs.contains { v6Matches(v6, $0.0, $0.1) } }
    return nameBlocked(host)
  }
}
`
}

const policy = loadPolicy()
const block = {
  ...policy.hostBlock,
  parsed: policy.hostBlock.cidrs.map(parseCidr),
}
checkCases(policy, block)

const outputs = [
  [tsPath, emitTs(block)],
  [swiftPath, emitSwift(block)],
]
writeOrCheckGenerated(repoRoot, outputs, {
  check: process.argv.includes('--check'),
  command: 'remote-image:generate',
  source,
})
