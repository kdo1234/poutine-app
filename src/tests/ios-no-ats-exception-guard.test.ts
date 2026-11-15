// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mobileConnectContentSecurityPolicy } from '../domain/contentSecurityPolicy'
import { repoRoot } from './sourceFileScanner'

// iOS loads https only (SEC-1): no App Transport Security exception in any iOS plist.
// LAN sync (TCP/TLS), Bonjour, Bluetooth and the Ollama relay over the sync channel are not ATS loads,
// and iOS code refuses a plain-http address with a message that names https.
const atsExceptionKeys = [
  'NSAllowsArbitraryLoads',
  'NSAllowsLocalNetworking',
  'NSAllowsArbitraryLoadsInWebContent',
  'NSAllowsArbitraryLoadsForMedia',
  'NSExceptionDomains',
  'NSExceptionAllowsInsecureHTTPLoads',
]

/** The ATS exception keys a plist's text names. */
function atsExceptionsIn(plist: string): string[] {
  return atsExceptionKeys.filter((key) => new RegExp(`<key>${key}</key>`, 'u').test(plist))
}

function infoPlists(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'DerivedData' || entry.name === 'build' || entry.name === 'Pods' || entry.name === 'node_modules' || entry.name === '.build') return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return infoPlists(path)
    return entry.name === 'Info.plist' ? [path] : []
  })
}

describe('iOS has no plain-http exception', () => {
  it('names an ATS exception key when a plist carries one', () => {
    expect(atsExceptionsIn('<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>')).toEqual(['NSAllowsLocalNetworking'])
    expect(atsExceptionsIn('<key>NSBonjourServices</key>')).toEqual([])
  })

  it('has no ATS exception key in any iOS Info.plist, and keeps the local-network keys', () => {
    const plists = infoPlists(join(repoRoot, 'ios'))
    expect(plists.length).toBeGreaterThan(0)
    for (const path of plists) expect(atsExceptionsIn(readFileSync(path, 'utf8')), path).toEqual([])
    const app = readFileSync(join(repoRoot, 'ios/App/App/App/Info.plist'), 'utf8')
    expect(app).toContain('<key>NSLocalNetworkUsageDescription</key>')
    expect(app).toContain('<key>NSBonjourServices</key>')
  })

  it('names no http: source in the iOS content security policy', () => {
    const policy = mobileConnectContentSecurityPolicy('production', { connectOrigins: ['http://192.168.1.4:11434', 'https://mac.local:11434'] })
    expect(policy).not.toMatch(/\bhttp:/u)
    expect(policy).toContain('https://mac.local:11434')
  })
})
