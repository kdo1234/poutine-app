// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { buildPeopleDirectoryUrl } from '../domain/peopleDirectoryConfig'

// iPhone/iPad reach a paired Mac's Ollama only over the encrypted LAN sync link
// (decision 8), which ATS does not govern, and never a plain-HTTP Ollama (aiProviders
// refuses one for chat and embeddings), so the Mac needs no ATS exception. The People
// directory is https-only on iOS too, so the plist carries no ATS exception at all
// (ios-no-ats-exception-guard.test.ts). The Local Network permission prompt must explain
// that the Mac's models are used too.
const plistPath = 'ios/App/App/App/Info.plist'
const plist = readFileSync(plistPath, 'utf8')

describe('iOS Info.plist — local networking for sync and the paired Mac\'s models', () => {
  it('carries no App Transport Security exception', () => {
    expect(plist).toContain('<key>NSBonjourServices</key>')
    expect(plist).not.toMatch(/NSAppTransportSecurity|NSAllowsLocalNetworking|NSAllowsArbitraryLoads/u)
  })

  it('refuses a LAN http People directory on iOS and keeps it for desktop', () => {
    const template = 'http://directory.local/people?email={email}'
    expect(buildPeopleDirectoryUrl(template, 'sam@example.com').ok).toBe(true)
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(buildPeopleDirectoryUrl(template, 'sam@example.com')).toEqual({ ok: false, reason: 'insecure-http' })
    expect(buildPeopleDirectoryUrl('https://directory.local/people?email={email}', 'sam@example.com').ok).toBe(true)
    vi.unstubAllGlobals()
  })

  it('names Mac model use in the Local Network permission prompt', () => {
    const description = /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>([^<]*)<\/string>/u.exec(plist)?.[1] ?? ''
    expect(description).toMatch(/sync/i)
    expect(description).toMatch(/Mac/i)
  })
})
